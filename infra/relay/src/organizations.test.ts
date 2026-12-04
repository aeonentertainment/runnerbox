import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { generateSigningKeyPair, signJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience, ORGANIZATIONS_HEADER } from "@runnerbox/contracts";
import { decodeJwt } from "jose";
import { clerkIdentity, type IdentityVerifier } from "./identity.ts";
import { MEMBERSHIP_LOOKUPS_PER_10_SECONDS, MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE } from "./ownerAccess.ts";
import { createRelay, MAX_LINKS_PER_OWNER } from "./relay.ts";
import { seal } from "./sealed.ts";
import { createStore } from "./store.ts";
import { stubClerk } from "./testing/clerkJwks.ts";
import { fakeClerk } from "./testing/fakeClerk.ts";
import { fakeMachines } from "./testing/fakeMachine.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// Organizations on the relay, against a fake of Clerk's Backend API that the relay's real client
// reads, and machines that answer as a server that knows owners. Alice is an admin of the
// organization, Bob a member, Carol an outsider, and Dave belongs to none.

const ISSUER = "https://relay.example.com";
const ORG = "org_example";
const org = { kind: "org", id: ORG } as const;
const TUNNEL = "https://tunnel.example.net";
const sealingKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const hostnameFor = (ownerId: string, environmentId: string) => `rbx-${createHash("sha256").update(`${ownerId}\0${environmentId}`).digest("hex").slice(0, 16)}.example.net`;

type Body = Record<string, unknown> & { error?: string };

// Everyone signs in with `token-<name>` as `user_<name>`.
const people = fakeIdentity(new Proxy<Record<string, string>>({}, { get: (_, token) => (typeof token === "string" && token.startsWith("token-") ? `user_${token.slice(6)}` : undefined) }));

async function setUp(options: { clerk?: boolean; identity?: IdentityVerifier; now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const keys = await generateSigningKeyPair();
  const store = createStore(sqliteD1(), now);
  const clerk = fakeClerk();
  clerk.set("user_alice", ORG, "admin");
  clerk.set("user_bob", ORG, "member");
  const machines = fakeMachines({ issuer: ISSUER, publicKey: keys.publicKey });
  const tunnels = fakeTunnels(() => TUNNEL);
  const slackPosts: string[] = [];
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.net", requireHttps: false, cleanupMode: "off" },
    memberships: options.clerk === false ? undefined : clerk.memberships,
    slack: { clientId: "client", clientSecret: "secret", signingSecret: "signing", sealingKey },
    store,
    identity: options.identity ?? people,
    tunnels: tunnels.provider,
    now,
    fetch: async (input, init) => {
      if (String(input).endsWith("/oauth.v2.access")) {
        return Response.json({ ok: true, access_token: "xoxb-token", team: { id: "T1", name: "Elsewhere" }, incoming_webhook: { url: "https://hooks.slack.com/services/T1/B1/x", channel: "#theirs" } });
      }
      if (String(input).startsWith("https://slack.com/")) return Response.json({ ok: true });
      if (String(input).startsWith("https://hooks.slack.com/")) {
        slackPosts.push(String(init?.body));
        return new Response("ok");
      }
      return machines.fetch(input, init);
    },
  });
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const response = await relay.fetch(
      new Request(`${ISSUER}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    );
    return { status: response.status, body: (await response.json()) as Body };
  };
  const linkProof = (key: { publicKey: string; privateKey: string }, environmentId: string, challenge: unknown, owner?: object) => {
    const iat = Math.floor(Date.now() / 1000);
    return signJwt({
      privateKey: key.privateKey,
      typ: CONNECT_TYP.linkProof,
      payload: {
        iss: environmentAudience(environmentId), aud: ISSUER, sub: environmentId, jti: crypto.randomUUID(), iat, exp: iat + 120,
        challenge, environmentId, environmentPublicKey: key.publicKey,
        descriptor: { environmentId, label: "example", serverVersion: "0.0.0", protocolVersion: 1 },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 4518 },
        ...(owner ? { owner } : {}),
      },
    });
  };
  // A new machine linked by `token`'s holder for `owner`, its proof naming `proofOwner`, or none for null.
  const link = async (token: string, environmentId: string, owner?: object, proofOwner: object | null = owner ?? null) => {
    const key = await machines.add(environmentId);
    const challenge = await call(token, "POST", "/v1/link/challenge", owner ? { owner } : undefined);
    if (challenge.status !== 200) return { ...challenge, key };
    return { ...(await call(token, "POST", "/v1/link", { proof: await linkProof(key, environmentId, challenge.body.challenge, proofOwner ?? undefined) })), key };
  };
  const environments = async (token: string) => (await call(token, "GET", "/v1/environments")).body as unknown as Array<Body>;
  // The environments listed, and whether the relay said organizations were left out.
  const listed = async (token: string) => {
    const response = await relay.fetch(new Request(`${ISSUER}/v1/environments`, { headers: { authorization: `Bearer ${token}` } }));
    const body = (await response.json()) as Array<Body>;
    return { ids: body.map((each) => each.environmentId), organizations: response.headers.get(ORGANIZATIONS_HEADER) };
  };
  const connect = (token: string, environmentId: string, owner?: object) => call(token, "POST", `/v1/environments/${environmentId}/connect`, { clientProofKeyThumbprint: "thumbprint", ...(owner ? { owner } : {}) });
  const status = (token: string, environmentId: string, orgId?: string) => call(token, "GET", `/v1/environments/${environmentId}/status${orgId ? `?org=${orgId}` : ""}`);
  // Where Slack sends the browser back after an install started with `state`.
  const slackCallback = async (state: string) => {
    const response = await relay.fetch(new Request(`${ISSUER}/v1/alerts/slack/callback?code=c1&state=${encodeURIComponent(state)}`));
    return { status: response.status, text: await response.text() };
  };
  return { relay, store, clerk, machines, tunnels, call, link, linkProof, environments, listed, connect, status, slackPosts, slackCallback };
}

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
  const { call, connect, link } = await setUp();
  await link("token-bob", "env-own");
  for (let index = 0; index < MEMBERSHIP_LOOKUPS_PER_MEMBER_PER_MINUTE; index++) assert.equal((await call("token-bob", "GET", "/v1/owners")).status, 200);
  assert.deepEqual((await call("token-bob", "GET", "/v1/owners")).body, { error: "rate_limited" });
  assert.equal((await call("token-alice", "GET", "/v1/owners")).status, 200, "another person");
  assert.equal((await connect("token-bob", "env-own")).status, 200, "his own machine asks nothing of Clerk");
});

test("many accounts each spending their own lookups reach the relay's cap, not Clerk's: organizations go unavailable, and own machines still answer", async () => {
  // At the start of a 10-second window, so the whole test falls in one.
  const offset = 10_000 - (Date.now() % 10_000);
  const { call, connect, link, listed, clerk } = await setUp({ now: () => Date.now() + offset });
  await link("token-alice", "env-org", org);
  await link("token-dave", "env-own");
  const perAccount = 100;
  const accounts = Math.ceil(MEMBERSHIP_LOOKUPS_PER_10_SECONDS / perAccount);
  for (let account = 0; account < accounts; account++) {
    for (let index = 0; index < perAccount; index++) await call(`token-crowd${account}`, "GET", "/v1/owners");
  }
  const lookups = clerk.state.lookups;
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
  const { call, linkProof, machines, environments } = await setUp();
  const prepared = await Promise.all(
    Array.from({ length: 6 }, async (_, index) => {
      const environmentId = `env-${index}`;
      const key = await machines.add(environmentId);
      const challenge = (await call("token-alice", "POST", "/v1/link/challenge", { owner: org })).body.challenge;
      return linkProof(key, environmentId, challenge, org);
    }),
  );
  const outcomes = await Promise.all(prepared.map(async (proof) => (await call("token-alice", "POST", "/v1/link", { proof })).body.error ?? "linked"));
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
  assert.deepEqual((await environments("token-alice")).map((each) => (each.owner as { kind: string }).kind), [...Array(4).fill("user"), ...Array(4).fill("org")]);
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
