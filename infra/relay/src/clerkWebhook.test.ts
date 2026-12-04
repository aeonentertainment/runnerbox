import assert from "node:assert/strict";
import { test } from "node:test";
import { environmentAudience } from "@runnerbox/contracts";
import { seal } from "./sealed.ts";
import { ISSUER, ORG, org, sealingKey, setUp } from "./testing/organizationRelay.ts";
import { svixHeaders } from "./testing/svix.ts";

// Clerk's webhook on the relay, signed the way Svix signs it, against the fake Clerk and machines
// in testing/organizationRelay.ts.

const membershipEvent = (type: string, userId: string) => ({ type, data: { organization: { id: ORG }, public_user_data: { user_id: userId } } });

async function relayWithWebhook(options: { webhook?: boolean } = {}) {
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
  const { send } = await relayWithWebhook();
  const event = membershipEvent("organizationMembership.deleted", "user_bob");
  const body = JSON.stringify(event);
  const now = Math.floor(Date.now() / 1000);

  assert.equal((await send(event, {})).status, 401, "unsigned");
  assert.equal((await send(event, await svixHeaders(body, { secret: new TextEncoder().encode("another-secret") }))).status, 401, "another endpoint's secret");
  assert.equal((await send(event, await svixHeaders(body, { at: now - 301 }))).status, 401, "too old");
  assert.equal((await send(event, await svixHeaders(body, { at: now + 301 }))).status, 401, "from the future");
  assert.equal((await send({ ...event, type: "organizationMembership.updated" }, await svixHeaders(body))).status, 401, "a body it wasn't signed for");

  const signed = await svixHeaders(body);
  assert.deepEqual((await send(event, signed)).body, { outcome: "handled", machines: 0, reached: 0 });
  assert.deepEqual((await send(event, signed)).body, { outcome: "duplicate" });
  assert.deepEqual((await send({ type: "session.created", data: { id: "sess_example" } })).body, { outcome: "ignored" });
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
  }
  assert.equal(tunnels.calls.filter((each) => each.startsWith("release")).length, 2);
  assert.deepEqual(machines.pushes.map((each) => [each.path, each.claims.sub, each.claims.owner]).toSorted(), [["/api/connect/unlinked", "env-a", org], ["/api/connect/unlinked", "env-b", org]]);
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
