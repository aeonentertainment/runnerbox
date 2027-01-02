import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningKeyPair, signJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience } from "@runnerbox/contracts";
import { decodeJwt } from "jose";
import { clerkIdentity } from "./identity.ts";
import { MEMBERSHIP_LOOKUPS_PER_10_SECONDS, MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE } from "./ownerAccess.ts";
import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import { LINK_FAILURES_PER_WINDOW, LINKS_PER_OWNER_PER_DAY } from "./relay.ts";
import { seal } from "./sealed.ts";
import { REMOVED_LINKS_PER_OWNER } from "./store.ts";
import { stubClerk } from "./testing/clerkJwks.ts";
import { racingD1 } from "./testing/interleavedD1.ts";
import { hostnameFor, ISSUER, ORG, org, sealingKey, setUp, stillClock, TUNNEL } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// Organizations on the relay: see testing/organizationRelay.ts for who's who.

test("a member lists an organization's machines and connects at their role, and an outsider gets nothing", async () => {
  const { link, environments, connect, status, call, machines } = await setUp();
  assert.equal((await link("token-alice", "env-org", org)).status, 200);

  const listed = (await environments("token-bob")).find((each) => each.environmentId === "env-org");
  assert.deepEqual([listed?.owner, listed?.role, typeof listed?.environmentPublicKey], [org, "member", "string"]);
  assert.deepEqual((await call("token-bob", "GET", "/v1/owners")).body, {
    userId: "user_bob",
    owners: [{ owner: { kind: "user", id: "user_bob" }, name: "Personal", role: "admin" }, { owner: org, name: "Example", role: "member" }],
  });

  assert.equal((await connect("token-bob", "env-org", org)).status, 200);
  assert.deepEqual(Object.entries(machines.seen.at(-1)!).filter(([name]) => ["sub", "owner", "role"].includes(name)), [["sub", "user_bob"], ["owner", org], ["role", "member"]]);
  assert.equal((await connect("token-alice", "env-org", org)).status, 200);
  assert.equal(machines.seen.at(-1)!.role, "admin");
  // A health check names the owner the machine is linked to.
  assert.equal((await status("token-bob", "env-org", ORG)).body.status, "online");
  assert.equal(machines.seen.at(-1)!.sub, ORG);

  assert.deepEqual(await environments("token-carol"), []);
  assert.deepEqual((await connect("token-carol", "env-org", org)).body, { error: "not_a_member" });
  assert.deepEqual((await status("token-carol", "env-org", ORG)).body, { error: "not_a_member" });
  assert.deepEqual((await connect("token-carol", "env-org")).body, { error: "environment_link_not_found" }, "nor as her own link");
  assert.deepEqual((await connect("token-bob", "env-org")).body, { error: "environment_link_not_found" }, "an organization's link is never a member's own");
});

test("membership is read on every call: a removed member is refused on the next one, and a role change shows on the next one", async () => {
  const { link, environments, connect, clerk, machines } = await setUp();
  await link("token-alice", "env-org", org);
  assert.equal((await connect("token-bob", "env-org", org)).status, 200);

  clerk.remove("user_bob", ORG);
  const lookups = clerk.state.lookups;
  assert.deepEqual((await connect("token-bob", "env-org", org)).body, { error: "not_a_member" });
  assert.deepEqual(await environments("token-bob"), []);
  assert.equal(clerk.state.lookups, lookups + 2, "Clerk was asked each time");

  clerk.set("user_bob", ORG, "admin");
  assert.equal((await connect("token-bob", "env-org", org)).status, 200);
  assert.equal(machines.seen.at(-1)!.role, "admin");
  assert.equal((await environments("token-bob"))[0]?.role, "admin");
  clerk.set("user_bob", ORG, "member");
  assert.equal((await connect("token-bob", "env-org", org)).status, 200);
  assert.equal(machines.seen.at(-1)!.role, "member");
});

test("organization claims in a Clerk token are ignored", async () => {
  const jwks = await stubClerk();
  try {
    const { link, call, connect, machines } = await setUp({ identity: clerkIdentity({ frontendApi: jwks.base, clientIds: ["cli"] }) });
    // Every shape Clerk has put an active organization in a token.
    const claims = { client_id: "cli", org_id: ORG, org_role: "org:admin", org_slug: "example", o: { id: ORG, rol: "admin", slg: "example" } };
    assert.equal((await link(await jwks.token({ client_id: "cli" }, "60s", "user_alice"), "env-org", org)).status, 200);

    const carol = await jwks.token(claims, "60s", "user_carol");
    assert.deepEqual((await connect(carol, "env-org", org)).body, { error: "not_a_member" });
    assert.deepEqual((await call(carol, "POST", "/v1/link/challenge", { owner: org })).body, { error: "not_a_member" });
    assert.deepEqual(((await call(carol, "GET", "/v1/owners")).body.owners as unknown[]).length, 1);

    const bob = await jwks.token(claims, "60s", "user_bob");
    assert.equal((await connect(bob, "env-org", org)).status, 200);
    assert.equal(machines.seen.at(-1)!.role, "member", "Clerk's role, not the token's");
    assert.deepEqual((await call(bob, "POST", "/v1/link/challenge", { owner: org })).body, { error: "admin_required" });
  } finally {
    jwks.close();
  }
});

test("if Clerk can't be reached, anything that needs it is refused, and a person's own machines still answer", async () => {
  const { link, connect, status, call, clerk, listed } = await setUp();
  await link("token-alice", "env-org", org);
  assert.equal((await link("token-alice", "env-own")).status, 200);
  assert.deepEqual(await listed("token-alice"), { ids: ["env-own", "env-org"], organizations: null });

  for (const failure of [() => void (clerk.state.down = true), () => void (clerk.state.status = 500)]) {
    failure();
    assert.deepEqual((await connect("token-bob", "env-org", org)).body, { error: "membership_unavailable" });
    assert.deepEqual((await status("token-bob", "env-org", ORG)).body, { error: "membership_unavailable" });
    assert.deepEqual(await listed("token-bob"), { ids: [], organizations: "unavailable" });
    assert.deepEqual(await listed("token-alice"), { ids: ["env-own"], organizations: "unavailable" }, "her own machines, saying organizations are missing");
    assert.deepEqual((await call("token-bob", "GET", "/v1/owners")).body, { error: "membership_unavailable" });
    assert.deepEqual((await call("token-alice", "POST", "/v1/link/challenge", { owner: org })).body, { error: "membership_unavailable" });
    assert.deepEqual((await call("token-alice", "GET", `/v1/alerts/destinations?org=${ORG}`)).body, { error: "membership_unavailable" });
    clerk.state.down = false;
    clerk.state.status = 200;
  }
  clerk.state.down = true;
  const lookups = clerk.state.lookups;
  assert.equal((await connect("token-alice", "env-own")).status, 200);
  assert.equal((await status("token-alice", "env-own")).body.status, "online");
  assert.equal((await link("token-alice", "env-own-2")).status, 200);
  assert.equal(clerk.state.lookups, lookups, "a person's own machine never asks Clerk");
});

test("one person can't spend the Clerk instance's lookups for everyone", async () => {
  const { call, connect, link } = await setUp({ now: stillClock() });
  await link("token-bob", "env-own");
  for (let index = 0; index < MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE; index++) assert.equal((await call("token-bob", "GET", "/v1/owners")).status, 200);
  assert.deepEqual((await call("token-bob", "GET", "/v1/owners")).body, { error: "rate_limited" });
  assert.equal((await call("token-alice", "GET", "/v1/owners")).status, 200, "another person");
  assert.equal((await connect("token-bob", "env-own")).status, 200, "his own machine asks nothing of Clerk");
});

test("many accounts each spending their own lookups reach the relay's cap, not Clerk's: organizations go unavailable, and own machines still answer", async () => {
  // A clock the test moves, from a 10-second window's start, so the budget is checked at the
  // window's last moment.
  let time = Math.floor(Date.now() / 10_000) * 10_000;
  const { call, connect, link, listed, clerk } = await setUp({ now: () => time });
  await link("token-alice", "env-org", org);
  await link("token-dave", "env-own");
  const perAccount = 100;
  const accounts = Math.ceil(MEMBERSHIP_LOOKUPS_PER_10_SECONDS / perAccount);
  for (let account = 0; account < accounts; account++) {
    for (let index = 0; index < perAccount; index++) await call(`token-crowd${account}`, "GET", "/v1/owners");
  }
  const lookups = clerk.state.lookups;
  time += 9_999;
  assert.deepEqual((await call("token-bob", "GET", "/v1/owners")).body, { error: "membership_unavailable" });
  assert.deepEqual((await connect("token-bob", "env-org", org)).body, { error: "membership_unavailable" });
  assert.deepEqual(await listed("token-dave"), { ids: ["env-own"], organizations: "unavailable" });
  assert.equal(clerk.state.lookups, lookups, "Clerk isn't asked past the cap");
  assert.ok(lookups <= MEMBERSHIP_LOOKUPS_PER_10_SECONDS + 2);
  assert.equal((await connect("token-dave", "env-own")).status, 200);
});

test("a person in more organizations than the relay reads is refused, never shown some of them", async () => {
  const { call, clerk, listed } = await setUp();
  for (let index = 0; index < 1_000; index++) clerk.set("user_erin", `org_many${index}`, "member");
  assert.equal(((await call("token-erin", "GET", "/v1/owners")).body.owners as unknown[]).length, 1_001);
  clerk.set("user_erin", "org_onemore", "member");
  assert.deepEqual((await call("token-erin", "GET", "/v1/owners")).body, { error: "membership_unavailable" });
  assert.deepEqual(await listed("token-erin"), { ids: [], organizations: "unavailable" });
});

test("only an organization's admins link to it, and the machine's signed owner must be the challenge's", async () => {
  const { link, call, linkProof, machines, store, tunnels, clerk } = await setUp();
  assert.deepEqual((await link("token-bob", "env-1", org)).body, { error: "admin_required" });
  assert.deepEqual((await link("token-carol", "env-1", org)).body, { error: "not_a_member" });
  assert.deepEqual((await link("token-alice", "env-1", { kind: "org", id: "org_other" })).body, { error: "not_a_member" });
  assert.deepEqual((await link("token-alice", "env-1", org, null)).body, { error: "owner_mismatch" }, "a machine that means to link personally");
  assert.deepEqual((await link("token-alice", "env-1", undefined, org)).body, { error: "owner_mismatch" }, "a personal challenge in an organization's proof");
  assert.deepEqual((await link("token-alice", "env-1", org, { kind: "org", id: "org_other" })).body, { error: "owner_mismatch" });

  // Demoted between the challenge and the link.
  const key = await machines.add("env-2");
  const challenge = (await call("token-alice", "POST", "/v1/link/challenge", { owner: org })).body.challenge;
  clerk.set("user_alice", ORG, "member");
  assert.deepEqual((await call("token-alice", "POST", "/v1/link", { proof: await linkProof(key, "env-2", challenge, org) })).body, { error: "admin_required" });
  clerk.set("user_alice", ORG, "admin");

  const linked = await link("token-alice", "env-3", org);
  assert.equal(linked.status, 200);
  assert.deepEqual([linked.body.cloudUserId, linked.body.owner, linked.body.linkedBy], [ORG, org, "user_alice"]);
  const row = await store.link({ ownerId: ORG, environmentId: "env-3" });
  assert.deepEqual([row?.owner_kind, row?.linked_by], ["org", "user_alice"]);
  assert.ok(tunnels.calls.at(-1)?.includes(hostnameFor(ORG, "env-3")), "the hostname comes from the owner");
  assert.equal(await store.link({ ownerId: "user_alice", environmentId: "env-3" }), null);
});

test("the link cap is per owner, and concurrent links can't pass it", async () => {
  let racing = false;
  const { call, linkProof, machines, environments } = await setUp({ db: racingD1(sqliteD1(), MAX_LINKS_PER_OWNER + 2, () => racing) });
  const prepared = await Promise.all(
    Array.from({ length: MAX_LINKS_PER_OWNER + 2 }, async (_, index) => {
      const environmentId = `env-${index}`;
      const key = await machines.add(environmentId);
      const challenge = (await call("token-alice", "POST", "/v1/link/challenge", { owner: org })).body.challenge;
      return linkProof(key, environmentId, challenge, org);
    }),
  );
  racing = true;
  const outcomes = await Promise.all(prepared.map(async (proof) => (await call("token-alice", "POST", "/v1/link", { proof })).body.error ?? "linked"));
  racing = false;
  assert.deepEqual(outcomes.toSorted(), ["link_limit_reached", "link_limit_reached", ...Array(MAX_LINKS_PER_OWNER).fill("linked")]);
  // Alice's own allowance is her own.
  const own = await Promise.all(
    Array.from({ length: MAX_LINKS_PER_OWNER }, async (_, index) => {
      const environmentId = `own-${index}`;
      const key = await machines.add(environmentId);
      const challenge = (await call("token-alice", "POST", "/v1/link/challenge")).body.challenge;
      return (await call("token-alice", "POST", "/v1/link", { proof: await linkProof(key, environmentId, challenge) })).status;
    }),
  );
  assert.deepEqual(own, Array(MAX_LINKS_PER_OWNER).fill(200));
  // Her own come first, then the organization's.
  assert.deepEqual((await environments("token-alice")).map((each) => (each.owner as { kind: string }).kind), [...Array(MAX_LINKS_PER_OWNER).fill("user"), ...Array(MAX_LINKS_PER_OWNER).fill("org")]);
});

test("a person with no organizations sees what they always did, and their own connect asks for an admin", async () => {
  const { link, environments, connect, status, call, machines, clerk } = await setUp();
  const linked = await link("token-dave", "env-own");
  assert.deepEqual([linked.body.cloudUserId, linked.body.owner, linked.body.linkedBy], ["user_dave", { kind: "user", id: "user_dave" }, "user_dave"]);
  assert.deepEqual(
    (await environments("token-dave")).map(({ environmentId, label, httpBaseUrl, owner, role }) => ({ environmentId, label, httpBaseUrl, owner, role })),
    [{ environmentId: "env-own", label: "example", httpBaseUrl: TUNNEL, owner: { kind: "user", id: "user_dave" }, role: "admin" }],
  );
  assert.deepEqual((await call("token-dave", "GET", "/v1/owners")).body, { userId: "user_dave", owners: [{ owner: { kind: "user", id: "user_dave" }, name: "Personal", role: "admin" }] });

  const lookups = clerk.state.lookups;
  assert.equal((await connect("token-dave", "env-own")).status, 200);
  const asked = machines.seen.at(-1)!;
  assert.deepEqual([asked.sub, asked.owner, asked.role], ["user_dave", undefined, "admin"]);
  assert.equal((await status("token-dave", "env-own")).body.status, "online");
  assert.equal(clerk.state.lookups, lookups);

  // A machine older than owners says nothing of what it granted; for a person's own link that's fine.
  machines.hooks.grant = () => ({});
  assert.equal((await connect("token-dave", "env-own")).status, 200);
});

test("the relay refuses a machine's answer that grants more than was asked, or to someone else", async () => {
  const { link, connect, machines } = await setUp();
  await link("token-alice", "env-org", org);
  await link("token-dave", "env-own");
  const refusedWith = async (grant: (asked: Record<string, unknown>) => Record<string, unknown>, token = "token-bob", environmentId = "env-org", owner: object | null = org) => {
    machines.hooks.grant = grant;
    try {
      return (await connect(token, environmentId, owner ?? undefined)).body.error;
    } finally {
      machines.hooks.grant = (asked) => asked;
    }
  };
  assert.equal(await refusedWith((asked) => ({ ...asked, role: "admin", scopes: ["history:read", "runners:read", "reviews:configure"] })), "environment_grant_invalid", "admin for a member");
  assert.equal(await refusedWith((asked) => ({ ...asked, scopes: ["history:read", "access:write"] })), "environment_grant_invalid", "a scope past the role");
  assert.equal(await refusedWith((asked) => ({ ...asked, memberId: "user_carol" })), "environment_grant_invalid", "for another member");
  assert.equal(await refusedWith((asked) => ({ ...asked, owner: { kind: "org", id: "org_other" } })), "environment_grant_invalid", "through another owner");
  assert.equal(await refusedWith(() => ({})), "environment_grant_invalid", "an organization's machine that says nothing");
  assert.equal(await refusedWith((asked) => ({ ...asked, owner: org }), "token-dave", "env-own", null), "environment_grant_invalid", "a person's machine naming an organization");
  assert.equal(await refusedWith((asked) => ({ ...asked, memberId: "user_bob" }), "token-dave", "env-own", null), "environment_grant_invalid");
  // Less than asked is the machine's to give.
  assert.equal(await refusedWith((asked) => ({ ...asked, role: "member", scopes: ["history:read"] }), "token-alice"), undefined);
});

test("an organization's machine registers recovery, replaces its tunnel, notifies and unlinks as a person's does", async () => {
  const { link, store, call, slackPosts } = await setUp();
  const { key, body } = await link("token-alice", "env-org", org);
  const signed = (typ: string, claims: object) => {
    const iat = Math.floor(Date.now() / 1000);
    return signJwt({ privateKey: key.privateKey, typ, payload: { iss: environmentAudience("env-org"), aud: ISSUER, sub: "env-org", jti: crypto.randomUUID(), iat, exp: iat + 60, environmentId: "env-org", ...claims } });
  };
  const origin = { localHttpHost: "127.0.0.1", localHttpPort: 4518 };
  const ownerKey = { ownerId: ORG, environmentId: "env-org" };

  // A new machine names its owner; one a release older names only `cloudUserId`, the owner's ID.
  for (const named of [{ owner: org }, {}]) {
    const proof = await signed(CONNECT_TYP.recovery, { cloudUserId: ORG, tunnelId: body.tunnelId, origin, ...named });
    assert.deepEqual(await call(null, "POST", "/v1/recovery/register", { proof }), { status: 200, body: { tunnelReleased: false } });
  }
  const allocation = (await store.allocation(ownerKey))!;
  assert.ok(await store.claimTunnelRelease(ownerKey, allocation.generation, allocation.tunnel_id!));
  const replaced = await call(null, "POST", "/v1/recovery/replace", { proof: await signed(CONNECT_TYP.replace, { cloudUserId: ORG, owner: org, tunnelId: null, origin }) });
  assert.equal(replaced.status, 200);
  assert.equal((await store.allocation(ownerKey))?.hostname, hostnameFor(ORG, "env-org"), "the same address");

  // Alerts go to the organization's destination.
  await store.putSlackDestination({ owner_id: ORG, team_id: "T1", team_name: "Example", channel: "#ci", webhook_encrypted: await seal(sealingKey, "https://hooks.slack.com/services/T1/B1/x"), token_encrypted: await seal(sealingKey, "xoxb"), connected_at: new Date().toISOString() });
  const notified = await call(null, "POST", "/v1/alerts/notify", { proof: await signed(CONNECT_TYP.notify, { cloudUserId: ORG, owner: org, alert: { kind: "job_failed", title: "build failed" } }) });
  assert.deepEqual([notified.body.sent, slackPosts.length], [true, 1]);

  assert.deepEqual((await call(null, "POST", "/v1/unlink", { proof: await signed(CONNECT_TYP.unlinkProof, {}) })).body, { ok: true });
  assert.equal(await store.link(ownerKey), null);
});

test("an admin removed while their Slack install is open can't finish it for the organization", async () => {
  const { call, clerk, slackCallback } = await setUp();
  const start = async (path: string) => new URL(String((await call("token-alice", "POST", path)).body.url)).searchParams.get("state") ?? "";
  const destination = async () => (await call("token-bob", "GET", `/v1/alerts/destinations?org=${ORG}`)).body.slack;

  const forOrg = await start(`/v1/alerts/slack/connect?org=${ORG}`);
  const own = await start("/v1/alerts/slack/connect");
  clerk.remove("user_alice", ORG);
  const lookups = clerk.state.lookups;
  const refused = await slackCallback(forOrg);
  assert.equal(refused.status, 403);
  assert.match(refused.text, /Only an admin/);
  assert.equal(clerk.state.lookups, lookups + 1, "Clerk was asked");
  assert.equal(await destination(), null);
  assert.equal((await slackCallback(own)).status, 200, "her own destination is still hers to connect");

  // Clerk down when the install finishes: refused, and the state stays unspent for a retry.
  clerk.set("user_alice", ORG, "admin");
  const again = await start(`/v1/alerts/slack/connect?org=${ORG}`);
  clerk.state.down = true;
  assert.equal((await slackCallback(again)).status, 503);
  clerk.state.down = false;
  assert.equal((await slackCallback(again)).status, 200);
  assert.equal((await destination() as { channel: string } | null)?.channel, "#theirs");
});

test("Slack destinations are per owner: members see the organization's, and only admins change it", async () => {
  const { call } = await setUp();
  const path = `/v1/alerts/destinations?org=${ORG}`;
  assert.deepEqual((await call("token-bob", "GET", path)).body, { slack: null });
  assert.deepEqual((await call("token-carol", "GET", path)).body, { error: "not_a_member" });
  assert.deepEqual((await call("token-bob", "POST", `/v1/alerts/slack/connect?org=${ORG}`)).body, { error: "admin_required" });
  assert.deepEqual((await call("token-bob", "DELETE", `/v1/alerts/slack?org=${ORG}`)).body, { error: "admin_required" });
  assert.deepEqual((await call("token-bob", "DELETE", "/v1/alerts/slack")).body, { ok: true }, "his own is his to change");

  const started = await call("token-alice", "POST", `/v1/alerts/slack/connect?org=${ORG}`);
  const state = new URL(String(started.body.url)).searchParams.get("state") ?? "";
  assert.equal(decodeJwt(state).sub, ORG, "the install lands on the organization's destination");
  assert.equal(decodeJwt(new URL(String((await call("token-alice", "POST", "/v1/alerts/slack/connect")).body.url)).searchParams.get("state") ?? "").sub, "user_alice");
  assert.deepEqual((await call("token-alice", "GET", "/v1/alerts/destinations?org=not-an-org")).body, { error: "invalid_request" });
});

test("a relay without Clerk's secret key knows no organizations and refuses any request naming one", async () => {
  const { link, call, connect, status, environments } = await setUp({ clerk: false });
  assert.equal((await link("token-alice", "env-own")).status, 200);
  assert.deepEqual((await call("token-alice", "GET", "/v1/owners")).body, { userId: "user_alice", owners: [{ owner: { kind: "user", id: "user_alice" }, name: "Personal", role: "admin" }] });
  assert.deepEqual((await environments("token-alice")).map((each) => each.environmentId), ["env-own"]);
  assert.equal((await connect("token-alice", "env-own")).status, 200);
  for (const answer of [
    await link("token-alice", "env-org", org),
    await connect("token-alice", "env-own", org),
    await status("token-alice", "env-own", ORG),
    await call("token-alice", "GET", `/v1/alerts/destinations?org=${ORG}`),
  ]) {
    assert.deepEqual([answer.status, answer.body.error], [403, "organizations_not_configured"]);
  }
});

test("an organization's admin removes a machine without it, and everything the link held is released", async () => {
  const { link, call, clerk, store, tunnels, environments } = await setUp();
  const unlink = (token: string, environmentId: string, owner?: object) => call(token, "POST", `/v1/environments/${environmentId}/unlink`, owner ? { owner } : undefined);
  for (let index = 0; index < MAX_LINKS_PER_OWNER; index++) assert.equal((await link("token-alice", `env-${index}`, org)).status, 200);
  assert.deepEqual((await link("token-alice", "env-next", org)).body.error, "link_limit_reached");

  assert.deepEqual((await unlink("token-bob", "env-0", org)).body, { error: "admin_required" });
  assert.deepEqual((await unlink("token-carol", "env-0", org)).body, { error: "not_a_member" });
  assert.deepEqual((await unlink("token-alice", "env-0")).body, { error: "environment_link_not_found" }, "it's not her own link");

  assert.deepEqual((await unlink("token-alice", "env-0", org)).body, { ok: true });
  assert.deepEqual((await unlink("token-alice", "env-1", org)).body, { ok: true });
  assert.equal(await store.allocation({ ownerId: ORG, environmentId: "env-0" }), null);
  assert.equal(tunnels.calls.filter((each) => each.startsWith("release")).length, 2);
  assert.ok(!(await environments("token-bob")).some((each) => each.environmentId === "env-0"));
  assert.equal((await link("token-alice", "env-next", org)).status, 200, "its slot is free");
  assert.deepEqual((await unlink("token-alice", "env-0", org)).body, { error: "environment_link_not_found" });

  // An admin who has left can't.
  clerk.remove("user_alice", ORG);
  assert.deepEqual((await unlink("token-alice", "env-2", org)).body, { error: "not_a_member" });

  // A person removes their own machine the same way.
  await link("token-dave", "env-own");
  assert.deepEqual((await unlink("token-dave", "env-own")).body, { ok: true });
  assert.equal(await store.link({ ownerId: "user_dave", environmentId: "env-own" }), null);
});

test("a machine removed without it is told so on each signed call, only with its own key, and a new link isn't shadowed", async () => {
  let clock = Date.now();
  const { link, call } = await setUp({ now: () => clock });
  const first = await link("token-alice", "env-org", org);
  const stranger = await generateSigningKeyPair();
  const origin = { localHttpHost: "127.0.0.1", localHttpPort: 4518 };
  const signedBy = (key: { privateKey: string }, typ: string, claims: object) => {
    const iat = Math.floor(Date.now() / 1000);
    return signJwt({ privateKey: key.privateKey, typ, payload: { iss: environmentAudience("env-org"), aud: ISSUER, sub: "env-org", jti: crypto.randomUUID(), iat, exp: iat + 60, environmentId: "env-org", ...claims } });
  };
  // Each machine-signed route, as a machine holding `key` calls it.
  const routes = (key: { privateKey: string }, tunnelId: unknown) => ({
    register: async () => call(null, "POST", "/v1/recovery/register", { proof: await signedBy(key, CONNECT_TYP.recovery, { cloudUserId: ORG, owner: org, tunnelId, origin }) }),
    replace: async () => call(null, "POST", "/v1/recovery/replace", { proof: await signedBy(key, CONNECT_TYP.replace, { cloudUserId: ORG, owner: org, tunnelId: null, origin }) }),
    notify: async () => call(null, "POST", "/v1/alerts/notify", { proof: await signedBy(key, CONNECT_TYP.notify, { cloudUserId: ORG, owner: org, alert: { kind: "job_failed", title: "build failed" } }) }),
    unlink: async () => call(null, "POST", "/v1/unlink", { proof: await signedBy(key, CONNECT_TYP.unlinkProof, {}) }),
  });
  const answers = async (key: { privateKey: string }, tunnelId: unknown) => {
    const all: Record<string, unknown> = {};
    for (const [name, route] of Object.entries(routes(key, tunnelId))) all[name] = await route();
    return all;
  };
  const today = { register: { status: 403, body: { error: "recovery_proof_invalid" } }, replace: { status: 403, body: { error: "recovery_proof_invalid" } }, notify: { status: 403, body: { error: "notify_proof_invalid" } }, unlink: { status: 403, body: { error: "unlink_proof_invalid" } } };
  assert.deepEqual(await answers(stranger, "tunnel-1"), today, "before: another key is refused");

  const removedAt = clock;
  assert.deepEqual((await call("token-alice", "POST", "/v1/environments/env-org/unlink", { owner: org })).body, { ok: true });
  // Later than the removal, still inside the proofs' minute.
  clock += 1_000;
  const gone = { status: 410, body: { error: "link_removed", unlinkedAt: new Date(removedAt).toISOString() } };
  assert.deepEqual(await answers(first.key, first.body.tunnelId), { register: gone, replace: gone, notify: gone, unlink: gone }, "the machine's own key, after its unlink too");
  assert.deepEqual(await answers(stranger, first.body.tunnelId), today, "after: another key learns nothing");

  // Linked again, with the key a new install makes: it works, and the old key gets today's answers.
  const again = await link("token-alice", "env-org", org);
  assert.equal(again.status, 200);
  assert.deepEqual((await routes(again.key, again.body.tunnelId).register()).body, { tunnelReleased: false });
  assert.deepEqual(await answers(first.key, again.body.tunnelId), today);
});

// The machine's signed unlink, at the relay's time `at`.
const unlinkProof = (key: { privateKey: string }, environmentId: string, at: number) => {
  const iat = Math.floor(at / 1000);
  return signJwt({ privateKey: key.privateKey, typ: CONNECT_TYP.unlinkProof, payload: { iss: environmentAudience(environmentId), aud: ISSUER, sub: environmentId, jti: crypto.randomUUID(), iat, exp: iat + 60, environmentId } });
};
const releases = (tunnels: { calls: string[] }) => tunnels.calls.filter((each) => each.startsWith("release")).length;

test("a teardown Cloudflare fails is retried only when due, however often an admin asks", async () => {
  let clock = Date.now();
  const { link, call, store, tunnels } = await setUp({ now: () => clock });
  await link("token-alice", "env-a", org);
  const removed = { ownerId: ORG, environmentId: "env-a" };
  const unlink = (token: string) => call(token, "POST", "/v1/environments/env-a/unlink", { owner: org });
  tunnels.hooks.failReleases = 2;
  assert.deepEqual((await unlink("token-alice")).body, { ok: true });
  assert.deepEqual([await store.link(removed), (await store.allocation(removed))?.state, tunnels.tunnels.size], [null, "deleting", 1]);
  assert.deepEqual((await unlink("token-bob")).body, { error: "admin_required" }, "a member learns nothing");

  const asked = releases(tunnels);
  for (let index = 0; index < 50; index++) assert.deepEqual((await unlink("token-alice")).body, { ok: true });
  assert.equal(releases(tunnels), asked, "not before the backoff");
  clock += 5 * 60_000;
  for (let index = 0; index < 50; index++) assert.deepEqual((await unlink("token-alice")).body, { ok: true });
  assert.equal(releases(tunnels), asked + 1, "once when due, and it fails again");
  clock += 10 * 60_000;
  assert.deepEqual((await unlink("token-alice")).body, { ok: true });
  assert.deepEqual([await store.allocation(removed), tunnels.tunnels.size], [null, 0]);
});

test("the machine asking again while its teardown is pending is answered only for its own key, once per proof, and the sweep finishes it", async () => {
  let clock = Date.now();
  const { link, call, store, tunnels, relay } = await setUp({ now: () => clock });
  const own = await link("token-dave", "env-own");
  const mine = { ownerId: "user_dave", environmentId: "env-own" };
  const unlink = async (proof?: string) => call(null, "POST", "/v1/unlink", { proof: proof ?? (await unlinkProof(own.key, "env-own", clock)) });
  tunnels.hooks.failReleases = 2;
  assert.deepEqual((await unlink()).body, { ok: true });
  const asked = releases(tunnels);
  assert.deepEqual((await unlink(await unlinkProof(await generateSigningKeyPair(), "env-own", clock))).body, { error: "unlink_proof_invalid" }, "another key learns nothing");
  const proof = await unlinkProof(own.key, "env-own", clock);
  assert.deepEqual((await unlink(proof)).body, { ok: true });
  assert.deepEqual((await unlink(proof)).body, { error: "replayed" });
  for (let index = 0; index < 10; index++) assert.deepEqual((await unlink()).body, { ok: true });
  assert.equal(releases(tunnels), asked, "not before the backoff");

  clock += 5 * 60_000;
  assert.deepEqual((await unlink()).body, { ok: true }, "due, and Cloudflare fails again");
  assert.equal((await store.allocation(mine))?.teardown_attempts, 2);
  clock += 5 * 60_000;
  assert.equal((await relay.sweep()).teardowns.due, 0, "the backoff doubled");
  clock += 5 * 60_000;
  assert.deepEqual((await relay.sweep()).teardowns, { due: 1, released: 1, deferred: 0, truncated: false });
  assert.deepEqual([await store.allocation(mine), tunnels.tunnels.size], [null, 0]);
});

test("the sweep never deletes a tunnel the machine got by linking again while it ran", async () => {
  let clock = Date.now();
  const { link, call, store, tunnels, relay } = await setUp({ now: () => clock });
  await link("token-alice", "env-a", org);
  await link("token-alice", "env-b", org);
  tunnels.hooks.failReleases = 2;
  for (const environmentId of ["env-a", "env-b"]) assert.deepEqual((await call("token-alice", "POST", `/v1/environments/${environmentId}/unlink`, { owner: org })).body, { ok: true });
  clock += 5 * 60_000;

  // While the sweep releases the first, the admin links env-b again, which finishes its teardown.
  let relinked: Awaited<ReturnType<typeof link>> | undefined;
  tunnels.hooks.beforeRelease = async () => {
    tunnels.hooks.beforeRelease = undefined;
    relinked = await link("token-alice", "env-b", org);
  };
  assert.deepEqual((await relay.sweep()).teardowns, { due: 2, released: 1, deferred: 0, truncated: false });
  assert.equal(relinked?.status, 200);
  const key = { ownerId: ORG, environmentId: "env-b" };
  const allocation = await store.allocation(key);
  assert.ok(await store.link(key));
  assert.deepEqual([allocation?.state, allocation?.tunnel_id], ["ready", relinked?.body.tunnelId]);
  assert.deepEqual([...tunnels.tunnels.keys()], [relinked?.body.tunnelId], "only the new tunnel is left");
});

test("linking a machine again while its teardown is pending finishes the teardown first, or waits for it", async () => {
  let clock = Date.now();
  const { link, call, store, tunnels } = await setUp({ now: () => clock });
  const key = { ownerId: "user_dave", environmentId: "env-own" };
  await link("token-dave", "env-own");
  tunnels.hooks.failReleases = 1;
  assert.deepEqual((await call("token-dave", "POST", "/v1/environments/env-own/unlink")).body, { ok: true });
  const pending = await store.allocation(key);

  assert.deepEqual((await link("token-dave", "env-own")).body.error, "teardown_pending", "not due yet");
  assert.deepEqual([await store.link(key), await store.allocation(key)], [null, pending], "nothing changed");
  clock += 5 * 60_000;
  tunnels.hooks.failReleases = 1;
  assert.deepEqual((await link("token-dave", "env-own")).body.error, "teardown_pending", "Cloudflare is down");
  assert.equal((await store.allocation(key))?.state, "deleting");

  clock += 10 * 60_000;
  const linked = await link("token-dave", "env-own");
  assert.equal(linked.status, 200);
  assert.ok(tunnels.calls.includes("release tunnel-1 and dns-tunnel-1"), "the old tunnel and DNS record went first");
  assert.deepEqual([...tunnels.tunnels.keys()], [linked.body.tunnelId]);
  assert.equal((await store.allocation(key))?.state, "ready");
});

test("only links that got their tunnel count against the day's limit, and failed ones have a limit of their own", async () => {
  let clock = Date.now();
  const { link, call, linkProof, tunnels } = await setUp({ now: () => clock });
  const keys = new Map<string, Awaited<ReturnType<typeof link>>["key"]>();
  const relink = async (environmentId: string) => {
    const challenge = await call("token-dave", "POST", "/v1/link/challenge");
    return call("token-dave", "POST", "/v1/link", { proof: await linkProof(keys.get(environmentId)!, environmentId, challenge.body.challenge) });
  };
  tunnels.hooks.failProvisions = MAX_LINKS_PER_OWNER;
  for (let index = 0; index < MAX_LINKS_PER_OWNER; index++) {
    const linked = await link("token-dave", `env-${index}`);
    keys.set(`env-${index}`, linked.key);
    assert.equal(linked.body.error, "tunnel_provisioning_failed");
  }
  for (let index = 0; index < LINKS_PER_OWNER_PER_DAY - MAX_LINKS_PER_OWNER; index++) assert.equal((await link("token-dave", `env-more-${index}`)).body.error, "link_limit_reached");
  assert.equal((await relink("env-0")).status, 200, "Cloudflare is back, and nothing refused or failed counted");

  tunnels.hooks.failProvisions = 99;
  for (let index = MAX_LINKS_PER_OWNER; index < LINK_FAILURES_PER_WINDOW; index++) assert.equal((await relink("env-1")).body.error, "tunnel_provisioning_failed");
  assert.equal((await relink("env-1")).body.error, "link_failures_limited");
  tunnels.hooks.failProvisions = 0;
  clock += 10 * 60_000;
  assert.equal((await relink("env-1")).status, 200);
});

test("a teardown pending from before retries is finished by the sweep, and with no key kept, a machine's unlink gets the ordinary 403", async () => {
  const seeded = `INSERT INTO allocations (owner_id, environment_id, hostname, http_base_url, tunnel_id, dns_record_id, origin_host, origin_port, state, generation, updated_at)
    VALUES ('user_dave', 'env-old', 'rbx-old.example.net', 'https://tunnel.example.net', 'tunnel-old', 'dns-old', '127.0.0.1', 4518, 'deleting', 3, '2026-01-01T00:00:00.000Z');`;
  const { call, relay, store, tunnels } = await setUp({ db: sqliteD1({ before: "0007_teardown_retries.sql", sql: seeded }) });
  const proof = await unlinkProof(await generateSigningKeyPair(), "env-old", Date.now());
  assert.deepEqual((await call(null, "POST", "/v1/unlink", { proof })).body, { error: "unlink_proof_invalid" });
  assert.deepEqual((await relay.sweep()).teardowns, { due: 1, released: 1, deferred: 0, truncated: false });
  assert.ok(tunnels.calls.includes("release tunnel-old and dns-old"));
  assert.equal(await store.allocation({ ownerId: "user_dave", environmentId: "env-old" }), null);
});

test("40 concurrent relinks of one machine can't pass the day's limit, and Cloudflare is asked at most once per slot", async () => {
  // The day's limit counts in UTC days and the clock moves ten minutes on below, so it starts at noon,
  // never where those minutes would cross into a new day.
  const noon = new Date();
  noon.setUTCHours(12, 0, 0, 0);
  let clock = noon.getTime();
  const { link, call, linkProof, tunnels } = await setUp({ now: () => clock });
  const first = await link("token-dave", "env-own");
  const relink = async () => {
    const challenge = await call("token-dave", "POST", "/v1/link/challenge");
    return call("token-dave", "POST", "/v1/link", { proof: await linkProof(first.key, "env-own", challenge.body.challenge) });
  };
  const provisions = () => tunnels.calls.filter((each) => each.startsWith("provision")).length;

  const answers = await Promise.all(Array.from({ length: 40 }, relink));
  const linked = answers.filter((each) => each.status === 200).length;
  // Each relink restarts the allocation, so a relink still provisioning when another starts gets
  // 409 rather than a tunnel; those give the day's slot back and keep a failure slot.
  assert.ok(linked >= 1 && linked <= LINKS_PER_OWNER_PER_DAY - 1, `${linked} linked`);
  assert.ok(provisions() - 1 <= LINKS_PER_OWNER_PER_DAY - 1 + LINK_FAILURES_PER_WINDOW, `${provisions()} provisions`);
  for (const { status, body } of answers) if (status !== 200) assert.ok(["link_rate_limited", "link_failures_limited", "provisioning_interrupted"].includes(body.error ?? ""), String(body.error));

  // Once the failure window ends, one at a time, the day's limit holds exactly.
  clock += 10 * 60_000;
  let total = 1 + linked;
  while ((await relink()).status === 200) total++;
  assert.equal(total, LINKS_PER_OWNER_PER_DAY);
  assert.equal((await relink()).body.error, "link_rate_limited");
});

test("a teardown Cloudflare always refuses is logged by machine and hostname, and is finished once an operator deletes it by hand and makes it due", async (t) => {
  let clock = Date.now();
  const db = sqliteD1();
  const { link, call, relay, tunnels } = await setUp({ now: () => clock, db });
  const logged = t.mock.method(console, "error", () => {});
  await link("token-dave", "env-own");
  tunnels.hooks.failReleases = Number.POSITIVE_INFINITY;
  assert.deepEqual((await call("token-dave", "POST", "/v1/environments/env-own/unlink")).body, { ok: true });
  for (let hour = 0; hour < 72; hour++) {
    clock += 60 * 60_000;
    await relay.sweep();
  }
  assert.equal((await link("token-dave", "env-own")).body.error, "teardown_pending", "still, three days on");

  const lines = logged.mock.calls.map((each) => JSON.parse(String(each.arguments[0])).teardownDeferred);
  const hostname = hostnameFor("user_dave", "env-own");
  assert.ok(lines.length > 10);
  for (const line of lines) assert.deepEqual([line.ownerId, line.environmentId, line.hostname, line.tunnelName, line.tunnelId], ["user_dave", "env-own", hostname, hostname.split(".")[0], "tunnel-1"]);

  // The operator deletes the tunnel and its DNS record in Cloudflare's dashboard, after which
  // Cloudflare answers 404, and makes the teardown due with the command connect-setup.md gives.
  tunnels.tunnels.clear();
  tunnels.records.clear();
  tunnels.hooks.failReleases = 0;
  await db.prepare("UPDATE allocations SET teardown_retry_at = 0 WHERE environment_id = ? AND state = 'deleting'").bind("env-own").run();
  assert.equal((await link("token-dave", "env-own")).status, 200);
});

test("linking and removing in a loop keeps 16 removed links per owner, and stops at 20 links a day", async () => {
  let clock = Date.now();
  const { link, call, store } = await setUp({ now: () => clock });
  for (let index = 0; index < 17; index++) {
    assert.equal((await link("token-dave", `env-${index}`)).status, 200);
    assert.deepEqual((await call("token-dave", "POST", `/v1/environments/env-${index}/unlink`)).body, { ok: true });
    clock += 1_000;
  }
  const kept = async (index: number) => (await store.removedLinks(`env-${index}`, "user_dave")).length;
  assert.deepEqual([await kept(0), await kept(1), await kept(16)], [0, 1, 1], "the oldest went");
  let count = 0;
  for (let index = 0; index < 17; index++) count += await kept(index);
  assert.equal(count, REMOVED_LINKS_PER_OWNER);

  for (let index = 17; index < LINKS_PER_OWNER_PER_DAY; index++) assert.equal((await link("token-dave", `env-${index}`)).status, 200);
  assert.deepEqual((await link("token-dave", "env-more")).body.error, "link_rate_limited");
  assert.equal((await link("token-alice", "env-hers")).status, 200, "per owner");
});
