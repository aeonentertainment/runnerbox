import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { ConnectionError, createClientRuntime, fetchProvenDescriptor } from "@runnerbox/client-runtime";
import { verifyProof } from "@runnerbox/connect/dpop";
import { type ConnectRole, RPC_METHODS } from "@runnerbox/contracts";
import { TEST_GRANT, writeTestLink } from "@runnerbox/server/src/testing/connectGrant.ts";
import { fakeConnectRelay } from "@runnerbox/server/src/testing/fakeConnectRelay.ts";
import { connectionSettled, reviewSettingsSeen, reviewUnapprovedRepo } from "@runnerbox/server/src/testing/reviewSettingsSeen.ts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { sessionMay } from "../lib/sessionMay.ts";
import { endHostedSession } from "./endHostedSession.ts";
import { createHostedPlatform } from "./hosted.ts";
import type { HostedSession } from "./hostedSession.ts";

// The hosted platform against a real server, with the relay faked: its keys, its Clerk token and
// what it leaves behind in the page.

const relayUrl = "https://relay.example.com";
const signedIn = { getToken: async () => "clerk-jwt", signOut: async () => {} };
const ORG = { kind: "org", id: "org_example" } as const;

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer({ fixtures: false });
  // The tunnel takes only sessions minted for the current link's owner.
  await writeTestLink(server.stateDir);
});
after(() => server.close());

// The relay, which grants the person `roles` by owner: by default, a member on their own link.
const fakeRelay = (environmentId: string, roles: Readonly<Record<string, ConnectRole>> = { [TEST_GRANT.ownerId]: "member" }) => fakeConnectRelay({ relayUrl, server, environmentId, roles });

// Any read of a global browser storage API counts, so a write can't slip past, and so does any
// write to the IndexedDB the platform is given, whose stores all share one prototype.
function watchStorage() {
  const touched: string[] = [];
  const names = ["localStorage", "sessionStorage", "indexedDB", "document"] as const;
  for (const name of names) {
    Object.defineProperty(globalThis, name, { configurable: true, get: () => (touched.push(name), undefined) });
  }
  const writes = (["put", "add", "delete", "clear"] as const).map((name) => mock.method(IDBObjectStore.prototype, name, function (this: unknown) {
    touched.push(`IndexedDB ${name}`);
    throw new Error("written");
  }));
  return {
    touched,
    restore: () => {
      names.forEach((name) => Reflect.deleteProperty(globalThis, name));
      writes.forEach((write) => write.mock.restore());
    },
  };
}

test("a proof key made in the page signs proofs the server's own check accepts, and its private half can't be exported", async () => {
  const generated = mock.method(crypto.subtle, "generateKey");
  const connect = createHostedPlatform({ relayUrl, session: signedIn, indexedDb: new IDBFactory() }).connect;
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

test("a Connect session opens with the page's Clerk token and key, and neither the platform nor the runtime touches browser storage or writes to the IndexedDB it was given", async () => {
  const { environmentId, publicKey } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  const relay = fakeRelay(environmentId);
  const storage = watchStorage();
  try {
    const runtime = createClientRuntime(createHostedPlatform({ relayUrl, session: signedIn, indexedDb: new IDBFactory() }));
    await runtime.load();
    // As the relay lists it, with the key it pinned at link.
    await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey }, relayUrl);
    assert.equal((await connectionSettled(runtime, environmentId))?.status, "connected");
    assert.deepEqual(relay.tokens, ["Bearer clerk-jwt"]);
    // The person's own link names no organization, as before organizations.
    assert.deepEqual(relay.asked, [null]);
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
  const platform = createHostedPlatform({ relayUrl, session, indexedDb: new IDBFactory() });
  const runtime = createClientRuntime(platform);
  await runtime.load();
  await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey }, relayUrl);
  await connectionSettled(runtime, environmentId);
  return { environmentId, platform, runtime };
}

// The test server linked to ORG for `run`, with reviews on for a repository whose account no one
// approved for Connect, and linked as before after.
async function linkedToOrg(run: (linked: { environmentId: string; publicKey: string }) => Promise<void>) {
  const linked = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  await writeTestLink(server.stateDir, ORG);
  await reviewUnapprovedRepo(server.stateDir);
  try {
    await run(linked);
  } finally {
    await writeTestLink(server.stateDir);
    await rm(join(server.stateDir, ".server", "reviews.json"), { force: true });
  }
}

test("through an organization's link, a member reads, and an admin also configures reviews within the accounts the owner approved", async () => {
  await linkedToOrg(async ({ environmentId, publicKey }) => {
    for (const role of ["member", "admin"] as const) {
      const relay = fakeRelay(environmentId, { [ORG.id]: role });
      try {
        const runtime = createClientRuntime(createHostedPlatform({ relayUrl, session: signedIn, indexedDb: new IDBFactory() }));
        await runtime.load();
        await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey, owner: ORG }, relayUrl);
        assert.equal((await connectionSettled(runtime, environmentId))?.status, "connected", role);
        const seen = await reviewSettingsSeen(runtime, environmentId);
        assert.deepEqual(relay.asked, [ORG.id]);
        if (role === "member") {
          assert.deepEqual([seen.scopes, seen.canConfigure, sessionMay(seen.scopes, RPC_METHODS.reviewsSetRules)], [["history:read", "runners:read"], false, false]);
        } else {
          assert.deepEqual([seen.scopes, seen.canConfigure, sessionMay(seen.scopes, RPC_METHODS.reviewsSetRules)], [["history:read", "runners:read", "reviews:configure"], true, true]);
          // The two refusals an admin can meet, in the server's own words, which name the repository.
          assert.match(seen.setRepo, /hasn't approved that repository's account for Connect/);
          assert.match(seen.setRules, /^Rules apply to every repository with reviews on, .*someone\/else/);
        }
        await runtime.remove(environmentId);
      } finally {
        relay.restore();
      }
    }
  });
});

test("a person no longer in the organization ends in a state that says so, without retrying", async () => {
  await linkedToOrg(async ({ environmentId, publicKey }) => {
    const relay = fakeRelay(environmentId, {});
    try {
      const runtime = createClientRuntime(createHostedPlatform({ relayUrl, session: signedIn, indexedDb: new IDBFactory() }));
      await runtime.load();
      await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey, owner: ORG }, relayUrl);
      const connection = await connectionSettled(runtime, environmentId);
      assert.deepEqual(connection?.status === "disconnected" ? [connection.message, connection.retryAt] : connection?.status, [new ConnectionError({ reason: "membership_ended" }).message, null]);
      await runtime.remove(environmentId);
    } finally {
      relay.restore();
    }
  });
});

test("a route that fails for good is set aside while the person's own, down for now, keeps being tried and connects once it's back", async () => {
  const { environmentId, publicKey } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
  // Linked to the person; they've left the organization that also lists it.
  const relay = fakeRelay(environmentId, { [TEST_GRANT.ownerId]: "admin" });
  relay.down.add(TEST_GRANT.ownerId);
  const runtime = createClientRuntime(createHostedPlatform({ relayUrl, session: signedIn, indexedDb: new IDBFactory() }));
  const until = async (done: () => boolean) => {
    const deadline = Date.now() + 10_000;
    while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const connection = () => runtime.store.getState().connections[environmentId];
  try {
    await runtime.load();
    // The same machine as both lists it: an organization's link, added first, and the person's own.
    await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey, owner: ORG, role: "member" }, relayUrl);
    await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey }, relayUrl);
    assert.deepEqual(runtime.store.getState().environments.map((saved) => saved.routes.length), [2]);
    // The relay can't reach the machine for the person's own link, and refuses the organization's.
    const asksOfOrg = () => relay.asked.filter((asked) => asked === ORG.id).length;
    await until(() => asksOfOrg() > 0 && connection()?.status === "disconnected");
    const waiting = connection();
    assert.deepEqual(waiting?.status === "disconnected" ? [waiting.reason, waiting.retryAt !== null] : waiting?.status, ["relay_refused", true]);
    const refusals = asksOfOrg();
    relay.down.delete(TEST_GRANT.ownerId);
    await until(() => connection()?.status === "connected");
    const connected = connection();
    assert.deepEqual(connected?.status === "connected" ? [connected.route, connected.scopes.includes("reviews:configure")] : connected?.status, [{ kind: "connect", relayUrl }, true]);
    // The organization's route wasn't asked again.
    assert.equal(asksOfOrg(), refusals);
  } finally {
    await runtime.remove(environmentId);
    relay.restore();
  }
});

test("signing out closes every Connect connection and forgets the machines reached only that way, its keys and app stores, even when Clerk's sign-out fails", async () => {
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
    const connect = createHostedPlatform({ relayUrl, session: { getToken: async () => null, signOut: async () => {} }, indexedDb: new IDBFactory() }).connect;
    assert.ok(connect);
    assert.deepEqual(await connect.status(), { relayUrl, signedIn: false });
    await assert.rejects(connect.requestCredential("env", "thumbprint"));
    await assert.rejects(connect.environments());
    assert.deepEqual(relay.tokens, []);
  } finally {
    relay.restore();
  }
});

test("it keeps a server token only bound to a key it made", async () => {
  const { catalog } = createHostedPlatform({ relayUrl, session: signedIn, indexedDb: new IDBFactory() });
  const direct = { environmentId: "env", label: "example", routes: [{ kind: "direct", url: "http://127.0.0.1:9" }], token: "secret", scopes: [], pairedAt: "" } as const;
  await assert.rejects(catalog.save(direct));
  await assert.rejects(catalog.save({ ...direct, proofKeyId: "not-made-here" }));
  assert.deepEqual(await catalog.list(), []);
});

test("a browser that won't keep anything for the page is refused before a code is spent", async () => {
  const blocked = new IDBFactory();
  blocked.open = () => {
    throw new DOMException("The user denied permission to access the database.", "SecurityError");
  };
  const { catalog } = createHostedPlatform({ relayUrl, session: signedIn, indexedDb: blocked });
  assert.equal(await catalog.canSaveTokens?.(), false);
  assert.deepEqual(await catalog.list(), []);
});
