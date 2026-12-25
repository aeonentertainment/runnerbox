import assert from "node:assert/strict";
import { test } from "node:test";
import { environmentAudience } from "@runnerbox/contracts";
import { seal } from "./sealed.ts";
import { ISSUER, ORG, org, sealingKey, setUp } from "./testing/organizationRelay.ts";
import { svixHeaders } from "./testing/svix.ts";

// Clerk's webhook on the relay, signed the way Svix signs it, against the fake Clerk and machines
// in testing/organizationRelay.ts.

const membershipEvent = (type: string, userId: string) => ({ type, data: { organization: { id: ORG }, public_user_data: { user_id: userId } } });

async function relayWithWebhook(options: Parameters<typeof setUp>[0] = {}) {
  const relay = await setUp(options);
  const send = async (event: object, headers?: Record<string, string>) => {
    const body = JSON.stringify(event);
    const response = await relay.relay.fetch(new Request(`${ISSUER}/v1/clerk/webhook`, { method: "POST", headers: { "content-type": "application/json", ...(headers ?? (await svixHeaders(body))) }, body }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const putSlack = async (ownerId: string) =>
    relay.store.putSlackDestination({ owner_id: ownerId, team_id: "T1", team_name: "Example", channel: "#ci", webhook_encrypted: await seal(sealingKey, "https://hooks.slack.com/services/T1/B1/x"), token_encrypted: await seal(sealingKey, "xoxb"), connected_at: new Date().toISOString() });
  return { ...relay, send, putSlack };
}

test("the webhook takes only a message Clerk signed in the last 5 minutes, and only once", async () => {
  // The relay's clock and the signatures' times are the same one, so how long the test takes can't
  // move a message across the 5-minute edge.
  const clock = Date.now();
  const { send } = await relayWithWebhook({ now: () => clock });
  const event = membershipEvent("organizationMembership.deleted", "user_bob");
  const body = JSON.stringify(event);
  const now = Math.floor(clock / 1000);

  assert.equal((await send(event, {})).status, 401, "unsigned");
  assert.equal((await send(event, await svixHeaders(body, { secret: new TextEncoder().encode("another-secret") }))).status, 401, "another endpoint's secret");
  assert.equal((await send(event, await svixHeaders(body, { at: now - 301 }))).status, 401, "too old");
  assert.equal((await send(event, await svixHeaders(body, { at: now + 301 }))).status, 401, "from the future");
  assert.equal((await send({ ...event, type: "organizationMembership.updated" }, await svixHeaders(body))).status, 401, "a body it wasn't signed for");

  const signed = await svixHeaders(body);
  assert.deepEqual((await send(event, signed)).body, { outcome: "handled", machines: 0, reached: 0 });
  assert.deepEqual((await send(event, signed)).body, { outcome: "duplicate" });
  assert.deepEqual((await send({ type: "session.created", data: { id: "sess_example" } })).body, { outcome: "ignored" });

  // Svix sends one signature per active secret while one is rolled; any valid one will do.
  const valid = await svixHeaders(body);
  const others = `v1,${btoa("not a signature")} v2,${valid["svix-signature"].slice(3)}`;
  assert.equal((await send(event, { ...valid, "svix-signature": `${others} ${valid["svix-signature"]}` })).status, 200);
  assert.equal((await send(event, { ...(await svixHeaders(body)), "svix-signature": others })).status, 401);
});

test("a body past 256 KB is refused before anything is checked, whatever its length says", async () => {
  const { relay } = await relayWithWebhook();
  const huge = JSON.stringify({ type: "user.deleted", data: { id: "user_alice", padding: "x".repeat(300 * 1024) } });
  const post = (headers: Record<string, string>) => relay.fetch(new Request(`${ISSUER}/v1/clerk/webhook`, { method: "POST", headers, body: huge }));
  assert.equal((await post({ "content-type": "application/json" })).status, 413, "declared");
  const unsure = await relay.fetch(
    new Request(`${ISSUER}/v1/clerk/webhook`, { method: "POST", body: new Blob([huge]).stream(), duplex: "half" } as RequestInit & { duplex: "half" }),
  );
  assert.equal(unsure.status, 413, "streamed with no length");
});

test("an organization's deletion whose teardown Cloudflare fails is finished by Svix's retry, after the backoff", async () => {
  let clock = Date.now();
  const { link, send, clerk, store, tunnels } = await relayWithWebhook({ now: () => clock });
  await link("token-alice", "env-a", org);
  clerk.delete(ORG);
  tunnels.hooks.failReleases = 1;
  const event = { type: "organization.deleted", data: { id: ORG } };
  // Svix signs each attempt again under the same message ID.
  const delivery = async () => send(event, await svixHeaders(JSON.stringify(event), { id: "msg_retried", at: Math.floor(clock / 1000) }));
  const key = { ownerId: ORG, environmentId: "env-a" };

  assert.deepEqual(await delivery(), { status: 503, body: { error: "teardown_pending" } });
  assert.equal(await store.link(key), null);
  assert.equal((await store.allocation(key))?.state, "deleting");
  assert.equal(tunnels.tunnels.size, 1, "the tunnel is still there");

  const asked = tunnels.calls.length;
  assert.deepEqual((await delivery()).status, 503, "Svix's quick retry");
  assert.equal(tunnels.calls.length, asked, "doesn't ask Cloudflare before the backoff");

  clock += 5 * 60_000;
  assert.deepEqual((await delivery()).body, { outcome: "handled", removed: 0 });
  assert.equal(await store.allocation(key), null);
  assert.equal(tunnels.tunnels.size, 0);
});

test("a member removed or their role changed: each of the organization's machines that answers ends their sessions", async () => {
  const { link, send, machines } = await relayWithWebhook();
  await link("token-alice", "env-a", org);
  await link("token-alice", "env-b", org);
  await link("token-alice", "env-own");
  machines.offline.add("env-b");

  assert.deepEqual((await send(membershipEvent("organizationMembership.deleted", "user_bob"))).body, { outcome: "handled", machines: 2, reached: 1 });
  assert.deepEqual(machines.pushes.map((each) => each.path), ["/api/connect/revoke"], "only the organization's machine that's up");
  const { claims } = machines.pushes[0]!;
  assert.deepEqual([claims.iss, claims.aud, claims.sub, claims.owner, claims.environmentId], [ISSUER, environmentAudience("env-a"), "user_bob", org, "env-a"]);
  assert.ok(Number(claims.changedAt) <= Number(claims.iat));

  machines.offline.delete("env-b");
  assert.deepEqual((await send(membershipEvent("organizationMembership.updated", "user_alice"))).body, { outcome: "handled", machines: 2, reached: 2 });
});

test("an organization deleted in Clerk loses its machines, their tunnels and its Slack destination, and only once Clerk says it's gone", async () => {
  const { link, send, clerk, store, tunnels, machines, putSlack } = await relayWithWebhook();
  await link("token-alice", "env-a", org);
  await link("token-alice", "env-b", org);
  await link("token-alice", "env-own");
  await putSlack(ORG);
  await putSlack("user_alice");
  const deleted = { type: "organization.deleted", data: { id: ORG } };

  assert.deepEqual((await send(deleted)).body, { outcome: "handled", removed: 0, stillExists: true }, "a forged or mistaken event changes nothing");
  assert.ok(await store.link({ ownerId: ORG, environmentId: "env-a" }));

  clerk.delete(ORG);
  assert.deepEqual((await send(deleted)).body, { outcome: "handled", removed: 2 });
  for (const environmentId of ["env-a", "env-b"]) {
    assert.equal(await store.link({ ownerId: ORG, environmentId }), null);
    assert.equal(await store.allocation({ ownerId: ORG, environmentId }), null);
    assert.equal((await store.removedLinks(environmentId, ORG)).length, 1, "kept so the machine can be told");
  }
  assert.equal(tunnels.calls.filter((each) => each.startsWith("release")).length, 2);
  assert.equal(await store.slackDestination(ORG), null);
  assert.ok(await store.slackDestination("user_alice"), "a member's own destination stays");
  assert.ok(await store.link({ ownerId: "user_alice", environmentId: "env-own" }), "and their own machine");
});

test("a person deleted in Clerk loses their own machines, not the organization's they linked", async () => {
  const { link, send, clerk, store } = await relayWithWebhook();
  await link("token-alice", "env-org", org);
  await link("token-alice", "env-own");
  clerk.delete("user_alice");
  assert.deepEqual((await send({ type: "user.deleted", data: { id: "user_alice" } })).body, { outcome: "handled", removed: 1 });
  assert.equal(await store.link({ ownerId: "user_alice", environmentId: "env-own" }), null);
  assert.ok(await store.link({ ownerId: ORG, environmentId: "env-org" }));
});

test("when Clerk can't say, the webhook fails so Svix delivers the message again", async () => {
  const { link, send, clerk, store } = await relayWithWebhook();
  await link("token-alice", "env-org", org);
  clerk.delete(ORG);
  // A 404 that isn't Clerk's `resource_not_found`, as from something in between, isn't "gone".
  clerk.state.status = 404;
  assert.deepEqual((await send({ type: "organization.deleted", data: { id: ORG } })).body, { error: "clerk_unavailable" });
  assert.ok(await store.link({ ownerId: ORG, environmentId: "env-org" }));
  clerk.state.status = 200;
  const event = { type: "organization.deleted", data: { id: ORG } };
  const headers = await svixHeaders(JSON.stringify(event));
  clerk.state.down = true;
  assert.deepEqual((await send(event, headers)).body, { error: "clerk_unavailable" });
  assert.ok(await store.link({ ownerId: ORG, environmentId: "env-org" }));
  clerk.state.down = false;
  assert.deepEqual((await send(event, headers)).body, { outcome: "handled", removed: 1 });
});

test("a relay without the webhook's secret has no webhook", async () => {
  const { send } = await relayWithWebhook({ webhook: false });
  assert.deepEqual(await send(membershipEvent("organizationMembership.deleted", "user_bob")), { status: 404, body: { error: "clerk_webhook_not_configured" } });
});
