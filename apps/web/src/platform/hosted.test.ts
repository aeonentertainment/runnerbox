import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createClientRuntime, fetchProvenDescriptor } from "@runnerbox/client-runtime";
import { verifyProof } from "@runnerbox/connect/dpop";
import { CONNECT_ROLE_SCOPES, type ConnectRole } from "@runnerbox/contracts";
import { TEST_GRANT, writeTestLink } from "@runnerbox/server/src/testing/connectGrant.ts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { endHostedSession } from "./endHostedSession.ts";
import { createHostedPlatform } from "./hosted.ts";
import type { HostedSession } from "./hostedSession.ts";

// The hosted platform against a real server, with the relay faked: its keys, its Clerk token and
// what it leaves behind in the page.

const relayUrl = "https://relay.example.com";
const signedIn = { getToken: async () => "clerk-jwt", signOut: async () => {} };

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer({ fixtures: false });
  // The tunnel takes only sessions minted for the current link's owner.
  await writeTestLink(server.stateDir);
});
after(() => server.close());

// The relay's connect call, as the real relay answers it: a one-time credential the environment
// minted for the client key named in the request.
function fakeRelay(environmentId: string, role: ConnectRole = "member") {
  const realFetch = globalThis.fetch;
  const tokens: Array<string | null> = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== relayUrl) return realFetch(input, init);
    tokens.push(new Headers(init?.headers).get("authorization"));
    const { clientProofKeyThumbprint } = JSON.parse(String(init?.body));
    const { code } = await Effect.runPromise(server.auth.createPairingCode(CONNECT_ROLE_SCOPES[role], { proofKeyThumbprint: clientProofKeyThumbprint, connect: { ...TEST_GRANT, role } }));
    return Response.json({ environmentId, httpBaseUrl: server.tunnelBaseUrl, credential: code, expiresAt: new Date(Date.now() + 60_000).toISOString() });
  });
  return { tokens, restore: () => fetchMock.mock.restore() };
}

// Any read of a browser storage API counts, so a write can't slip past.
function watchStorage() {
  const touched: string[] = [];
  const names = ["localStorage", "sessionStorage", "indexedDB", "document"] as const;
  for (const name of names) {
    Object.defineProperty(globalThis, name, { configurable: true, get: () => (touched.push(name), undefined) });
  }
  return { touched, restore: () => names.forEach((name) => Reflect.deleteProperty(globalThis, name)) };
}

test("a proof key made in the page signs proofs the server's own check accepts, and its private half can't be exported", async () => {
  const generated = mock.method(crypto.subtle, "generateKey");
  const connect = createHostedPlatform({ relayUrl, session: signedIn }).connect;
  assert.ok(connect);
  const key = await connect.createProofKey();
  const proof = await connect.prove(key.keyId, { method: "POST", url: "https://env.example.com/api/auth/ws-ticket" });
  const verified = await verifyProof(proof, { method: "POST", path: "/api/auth/ws-ticket", now: Date.now() });
  assert.equal(verified.thumbprint, key.thumbprint);

  const pair = await generated.mock.calls[0]?.result;
  generated.mock.restore();
  assert.ok(pair && "privateKey" in pair);
  assert.equal(pair.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", pair.privateKey));
  await assert.rejects(crypto.subtle.exportKey("jwk", pair.privateKey));
});

test("a Connect session opens with the page's Clerk token and key, and neither the platform nor the runtime touches browser storage", async () => {
  const { environmentId, publicKey } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  const relay = fakeRelay(environmentId);
  const storage = watchStorage();
  try {
    const runtime = createClientRuntime(createHostedPlatform({ relayUrl, session: signedIn }));
    await runtime.load();
    // As the relay lists it, with the key it pinned at link.
    await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey }, relayUrl);
    const deadline = Date.now() + 5_000;
    while (runtime.store.getState().connections[environmentId]?.status !== "connected" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(runtime.store.getState().connections[environmentId]?.status, "connected");
    assert.deepEqual(relay.tokens, ["Bearer clerk-jwt"]);
    await runtime.remove(environmentId);
    assert.deepEqual(storage.touched, []);
  } finally {
    storage.restore();
    relay.restore();
  }
});

// A runtime on the hosted platform, connected to the test server through the fake relay.
async function connectedRuntime(session: HostedSession) {
  const { environmentId, publicKey } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  const platform = createHostedPlatform({ relayUrl, session });
  const runtime = createClientRuntime(platform);
  await runtime.load();
  await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey }, relayUrl);
  const deadline = Date.now() + 5_000;
  while (runtime.store.getState().connections[environmentId]?.status !== "connected" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  return { environmentId, platform, runtime };
}

test("a Connect session holds what the server granted its role: a member reads, an admin also configures reviews", async () => {
  const { environmentId: id } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  for (const [role, expected] of [["member", "history:read runners:read"], ["admin", "history:read runners:read reviews:configure"]] as const) {
    const relay = fakeRelay(id, role);
    try {
      const { environmentId, runtime } = await connectedRuntime(signedIn);
      const connection = runtime.store.getState().connections[environmentId];
      assert.equal(connection?.status === "connected" ? connection.scopes.join(" ") : connection?.status, expected, role);
      await runtime.remove(environmentId);
    } finally {
      relay.restore();
    }
  }
});

test("signing out closes every connection and forgets its machines, keys and app stores, even when Clerk's sign-out fails", async () => {
  const relay = fakeRelay((await Effect.runPromise(fetchProvenDescriptor(server.baseUrl))).environmentId);
  const signedOut: string[] = [];
  const clerkDown = new Error("Clerk is unreachable");
  try {
    const failingSignOut = async () => {
      signedOut.push("clerk");
      throw clerkDown;
    };
    const { platform, runtime } = await connectedRuntime({ getToken: signedIn.getToken, signOut: failingSignOut });
    const connect = platform.connect;
    assert.ok(connect);
    const key = await connect.createProofKey();
    await assert.rejects(endHostedSession({ runtime, platform, clearStores: () => signedOut.push("stores") }), clerkDown);
    assert.deepEqual(runtime.store.getState().connections, {});
    assert.deepEqual(runtime.store.getState().environments, []);
    assert.deepEqual(await platform.catalog.list(), []);
    await assert.rejects(connect.prove(key.keyId, { method: "GET", url: `${server.tunnelBaseUrl}/` }));
    assert.deepEqual(signedOut, ["stores", "clerk"]);
  } finally {
    relay.restore();
  }
});

test("signed out, it asks the relay for nothing", async () => {
  const relay = fakeRelay("unused");
  try {
    const connect = createHostedPlatform({ relayUrl, session: { getToken: async () => null, signOut: async () => {} } }).connect;
    assert.ok(connect);
    assert.deepEqual(await connect.status(), { relayUrl, signedIn: false });
    await assert.rejects(connect.requestCredential("env", "thumbprint"));
    await assert.rejects(connect.environments());
    assert.deepEqual(relay.tokens, []);
  } finally {
    relay.restore();
  }
});

test("it keeps no server tokens, so pairing by address is refused before its code is spent", async () => {
  const { catalog } = createHostedPlatform({ relayUrl, session: signedIn });
  assert.equal(await catalog.canSaveTokens?.(), false);
  await assert.rejects(catalog.save({ environmentId: "env", label: "example", routes: [{ kind: "direct", url: "http://127.0.0.1:9" }], token: "secret", scopes: [], pairedAt: "" }));
  assert.deepEqual(await catalog.list(), []);
});
