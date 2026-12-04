import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { fakeClerk } from "./testing/fakeClerk.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { serveFetch } from "./testing/serveFetch.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// An organization's machine end to end: a real runnerbox server linked to an organization by its
// own link code, the relay over HTTP with Clerk's Backend API faked, and clients for an admin, a
// member and an outsider. Alice is the admin, Bob a member, Carol neither.

const org = { kind: "org", id: "org_example" } as const;
const clerk = fakeClerk();
let server: Awaited<ReturnType<typeof startTestServer>>;
let relayHttp: Awaited<ReturnType<typeof serveFetch>>;

before(async () => {
  server = await startTestServer();
  clerk.set("user_alice", org.id, "admin");
  clerk.set("user_bob", org.id, "member");
  const keys = await generateSigningKeyPair();
  const relay = createRelay({
    config: { issuer: "https://relay.example.com", signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "connect.example.com", requireHttps: false, cleanupMode: "off" },
    memberships: clerk.memberships,
    store: createStore(sqliteD1(), Date.now),
    identity: fakeIdentity({ "token-alice": "user_alice", "token-bob": "user_bob", "token-carol": "user_carol" }),
    tunnels: fakeTunnels(() => server.tunnelBaseUrl).provider,
    now: Date.now,
    fetch: (input, init) => fetch(input, init),
  });
  relayHttp = await serveFetch((request) => relay.fetch(request));
  // The CLI's default bounds: admins may change review settings, for no account.
  await Effect.runPromise(server.cloudLink.link({ relayUrl: relayHttp.url, accessToken: "token-alice", userId: "user_alice", owner: org, tunnelPort: server.tunnelPort, policy: { membersOnly: false, githubAccounts: [] } }));
});

after(async () => {
  await relayHttp.close();
  await server.close();
});

const environmentId = async () => ((await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string }).environmentId;
const prover = (key: ProofKey) => (request: { method: string; url: string }) => createProof(key, request);

async function scopesFor(token: string) {
  const key = await createProofKey();
  const granted = await relayClient(relayHttp.url).connect(token, await environmentId(), key.thumbprint, org);
  return (await Effect.runPromise(pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prover(key)))).scopes;
}

test("the organization's machine grants each member the role Clerk gives them, and an outsider nothing", async () => {
  const relay = relayClient(relayHttp.url);
  const id = await environmentId();
  assert.deepEqual((await relay.environments("token-bob")).map((each) => [each.environmentId, each.owner, each.role]), [[id, org, "member"]]);
  assert.equal((await relay.status("token-bob", id, org)).status, "online");

  assert.deepEqual(await scopesFor("token-bob"), ["history:read", "runners:read"]);
  assert.deepEqual(await scopesFor("token-alice"), ["history:read", "runners:read", "reviews:configure"]);
  await assert.rejects(scopesFor("token-carol"), (error) => error instanceof RelayError && error.code === "not_a_member");

  // A role change shows on the next connect, at the machine as at the relay.
  clerk.set("user_bob", org.id, "admin");
  assert.deepEqual(await scopesFor("token-bob"), ["history:read", "runners:read", "reviews:configure"]);
  clerk.remove("user_bob", org.id);
  await assert.rejects(scopesFor("token-bob"), (error) => error instanceof RelayError && error.code === "not_a_member");
});
