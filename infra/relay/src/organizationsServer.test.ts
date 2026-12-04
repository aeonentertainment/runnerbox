import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { issueTicket, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { startRelayOverHttp } from "./testing/relayOverHttp.ts";

// An organization's machine end to end: a real runnerbox server linked to an organization by its
// own link code, the relay over HTTP with Clerk's Backend API faked, and clients for an admin, a
// member and an outsider, and Clerk's webhook. Alice is the admin, Bob a member, Carol neither.

const org = { kind: "org", id: "org_example" } as const;
let server: Awaited<ReturnType<typeof startTestServer>>;
let relayHttp: Awaited<ReturnType<typeof startRelayOverHttp>>;

before(async () => {
  server = await startTestServer();
  relayHttp = await startRelayOverHttp({ tunnelTarget: () => server.tunnelBaseUrl, oauth: { "token-alice": "user_alice", "token-bob": "user_bob", "token-carol": "user_carol" } });
  relayHttp.clerk.set("user_alice", org.id, "admin");
  relayHttp.clerk.set("user_bob", org.id, "member");
  // The CLI's default bounds: admins may change review settings, for no account.
  await Effect.runPromise(server.cloudLink.link({ relayUrl: relayHttp.url, accessToken: "token-alice", userId: "user_alice", owner: org, tunnelPort: server.tunnelPort, policy: { membersOnly: false, githubAccounts: [] } }));
});

after(async () => {
  await relayHttp.close();
  await server.close();
});

const environmentId = async () => ((await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string }).environmentId;
const prover = (key: ProofKey) => (request: { method: string; url: string }) => createProof(key, request);

// A Connect session for `token`'s holder on the organization's machine: its scopes, and whether
// it still gets a socket ticket.
async function sessionFor(token: string) {
  const key = await createProofKey();
  const granted = await relayClient(relayHttp.url).connect(token, await environmentId(), key.thumbprint, org);
  const paired = await Effect.runPromise(pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prover(key)));
  const live = () => Effect.runPromise(issueTicket(granted.httpBaseUrl, paired.token, prover(key))).then(() => true, () => false);
  return { scopes: paired.scopes, live };
}
const scopesFor = async (token: string) => (await sessionFor(token)).scopes;

test("the organization's machine grants each member the role Clerk gives them, and an outsider nothing", async () => {
  const relay = relayClient(relayHttp.url);
  const id = await environmentId();
  assert.deepEqual((await relay.environments("token-bob")).map((each) => [each.environmentId, each.owner, each.role]), [[id, org, "member"]]);
  assert.equal((await relay.status("token-bob", id, org)).status, "online");

  assert.deepEqual(await scopesFor("token-bob"), ["history:read", "runners:read"]);
  assert.deepEqual(await scopesFor("token-alice"), ["history:read", "runners:read", "reviews:configure"]);
  await assert.rejects(scopesFor("token-carol"), (error) => error instanceof RelayError && error.code === "not_a_member");

  // A role change shows on the next connect, at the machine as at the relay.
  relayHttp.clerk.set("user_bob", org.id, "admin");
  assert.deepEqual(await scopesFor("token-bob"), ["history:read", "runners:read", "reviews:configure"]);
  relayHttp.clerk.remove("user_bob", org.id);
  await assert.rejects(scopesFor("token-bob"), (error) => error instanceof RelayError && error.code === "not_a_member");
});

test("Clerk's webhook ends a removed member's sessions on the machine, and leaves everyone else's", async () => {
  relayHttp.clerk.set("user_bob", org.id, "member");
  const bob = await sessionFor("token-bob");
  const alice = await sessionFor("token-alice");
  assert.deepEqual([await bob.live(), await alice.live()], [true, true]);

  relayHttp.clerk.remove("user_bob", org.id);
  const event = { type: "organizationMembership.deleted", data: { organization: { id: org.id }, public_user_data: { user_id: "user_bob" } } };
  assert.deepEqual(await relayHttp.webhook(event), { outcome: "handled", machines: 1, reached: 1 });
  assert.deepEqual([await bob.live(), await alice.live()], [false, true]);
});

// Last: it removes the link.
test("an admin removes the organization's machine from the relay without it", async () => {
  const relay = relayClient(relayHttp.url);
  const id = await environmentId();
  await assert.rejects(relay.removeLink("token-carol", id, org), (error) => error instanceof RelayError && error.code === "not_a_member");
  assert.deepEqual(await relay.removeLink("token-alice", id, org), { ok: true });
  assert.deepEqual(await relay.environments("token-alice"), []);
  await assert.rejects(scopesFor("token-alice"), (error) => error instanceof RelayError && error.code === "environment_link_not_found");
});
