import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { after, before, mock, test } from "node:test";
import { ConnectionError, createClientRuntime, fetchProvenDescriptor, issueTicket } from "@runnerbox/client-runtime";
import { createProof, createProofKey } from "@runnerbox/connect/dpop";
import { ALL_SCOPES, DESCRIPTOR_PATH } from "@runnerbox/contracts";
import { writeTestLink } from "@runnerbox/server/src/testing/connectGrant.ts";
import { fakeConnectRelay } from "@runnerbox/server/src/testing/fakeConnectRelay.ts";
import { connectionSettled } from "@runnerbox/server/src/testing/reviewSettingsSeen.ts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { IDBFactory } from "fake-indexeddb";
import { endHostedSession } from "./endHostedSession.ts";
import { createHostedPlatform } from "./hosted.ts";
import { hostedCatalog } from "./hostedCatalog.ts";

// The hosted web app pairing with no account: by address and code against a real server, kept in
// IndexedDB across a reload, and left in place by a Connect sign-out. One IDBFactory stands for
// the browser's storage for this origin; a new platform over it is the page loaded again.

const relayUrl = "https://relay.example.com";
const signedOut = { getToken: async () => null, signOut: async () => {} };

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer({ fixtures: false });
});
after(() => server.close());

const load = async (indexedDb: IDBFactory, session: { getToken: () => Promise<string | null>; signOut: () => Promise<void> } = signedOut) => {
  const runtime = createClientRuntime(createHostedPlatform({ relayUrl, session, indexedDb }));
  await runtime.load();
  return runtime;
};

const OWNER_SCOPES = [...ALL_SCOPES].sort();
const scopesOf = (runtime: Awaited<ReturnType<typeof load>>, environmentId: string) => {
  const connection = runtime.store.getState().connections[environmentId];
  return connection?.status === "connected" ? [...connection.scopes].sort() : connection;
};

test("paired by address and code with no account, the page connects with the owner's scopes, and again after a reload without a new code", async () => {
  const storage = new IDBFactory();
  const first = await load(storage);
  const { code } = await server.createPairingCode(["history:read", "runners:read", "access:write"]);
  const { environmentId, proofKeyId } = await first.pairDirect(server.baseUrl, code, "web app");
  assert.ok(proofKeyId);
  await connectionSettled(first, environmentId);
  assert.deepEqual(scopesOf(first, environmentId), OWNER_SCOPES);

  const reloaded = await load(storage);
  await connectionSettled(reloaded, environmentId);
  assert.deepEqual(scopesOf(reloaded, environmentId), OWNER_SCOPES);
  const sessions = await Effect.runPromise(server.auth.list(""));
  assert.deepEqual(sessions.map((session) => session.label), ["web app"], "one pairing, no second");

  // The first load's page is closed, which stops its connection, then the pairing is forgotten.
  await first.remove(environmentId);
  await reloaded.remove(environmentId);
  assert.deepEqual(await hostedCatalog(storage).catalog.list(), [], "forgetting it takes it out of storage");
});

test("the token the page stored gets nothing without the page's key, from another key or none", async () => {
  const storage = new IDBFactory();
  const runtime = await load(storage);
  const { code } = await server.createPairingCode(["history:read", "runners:read"]);
  const { environmentId } = await runtime.pairDirect(server.baseUrl, code, "web app");
  // Read straight out of storage, as anything with the origin's storage could.
  const [stored] = await hostedCatalog(storage).catalog.list();
  assert.ok(stored?.token);
  const otherKey = await createProofKey();
  const refusal = (prove?: Parameters<typeof issueTicket>[2]) => Effect.runPromise(Effect.flip(issueTicket(server.baseUrl, stored.token!, prove)).pipe(Effect.map((error) => error.reason), Effect.orElseSucceed(() => "ok")));
  assert.equal(await refusal(), "unauthorized");
  assert.equal(await refusal((request) => createProof(otherKey, request)), "unauthorized");
  await runtime.remove(environmentId);
});

test("a server too old to bind the session is refused before the code is spent", async () => {
  const realFetch = globalThis.fetch;
  // The descriptor as a server from before key-bound pairing answers it; its proof still checks.
  const older = mock.method(globalThis, "fetch", async (request: RequestInfo | URL, init?: RequestInit) => {
    const response = await realFetch(request, init);
    if (new URL(String(request)).pathname !== DESCRIPTOR_PATH) return response;
    const { pairsKeyBound: _dropped, ...descriptor } = (await response.json()) as Record<string, unknown>;
    return Response.json(descriptor);
  });
  const runtime = await load(new IDBFactory());
  const { code } = await server.createPairingCode(["history:read"]);
  try {
    await assert.rejects(runtime.pairDirect(server.baseUrl, code, "web app"), (error: unknown) => error instanceof ConnectionError && error.reason === "pairing_unbound");
  } finally {
    older.mock.restore();
  }
  const { environmentId } = await runtime.pairDirect(server.baseUrl, code, "web app");
  await runtime.remove(environmentId);
});

test("signing out of Connect forgets the Connect route and keeps the pairing, still connected", async () => {
  const link = await writeTestLink(server.stateDir);
  const { environmentId, publicKey } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  const relay = fakeConnectRelay({ relayUrl, server, environmentId, roles: { user_example: "member" } });
  const storage = new IDBFactory();
  try {
    const signedIn = { getToken: async () => "clerk-jwt", signOut: async () => {} };
    const platform = createHostedPlatform({ relayUrl, session: signedIn, indexedDb: storage });
    const runtime = createClientRuntime(platform);
    await runtime.load();
    const { code } = await server.createPairingCode(["history:read", "runners:read", "access:write"]);
    await runtime.pairDirect(server.baseUrl, code, "web app");
    await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey }, relayUrl);
    assert.deepEqual(runtime.store.getState().environments.map((saved) => saved.routes.map((route) => route.kind)), [["direct", "connect"]]);

    await endHostedSession({ runtime, platform, clearStores: () => {} });
    assert.deepEqual(runtime.store.getState().environments.map((saved) => saved.routes.map((route) => route.kind)), [["direct"]]);
    assert.equal((await connectionSettled(runtime, environmentId))?.status, "connected");
    const reloaded = await load(storage);
    assert.deepEqual(reloaded.store.getState().environments.map((saved) => saved.routes), [[{ kind: "direct", url: server.baseUrl }]]);
    await runtime.remove(environmentId);
    await reloaded.remove(environmentId);
  } finally {
    relay.restore();
    await rm(link, { force: true });
  }
});
