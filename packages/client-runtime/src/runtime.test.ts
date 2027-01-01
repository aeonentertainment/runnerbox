import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { DESCRIPTOR_PATH, LinkedEnvironments, type OrgOwner, PROTOCOL_VERSION, serverProofMessage } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import type { SavedEnvironment } from "./environments.ts";
import { createClientRuntime } from "./runtime.ts";

// A stub server's identity: its own Ed25519 key, and the descriptor it answers with, signing
// whatever nonce the client sends.
const stubIdentity = (environmentId: string) => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", { publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const describe = (request: IncomingMessage) => {
    const url = new URL(request.url ?? "/", "http://stub");
    if (url.pathname !== DESCRIPTOR_PATH) return null;
    const nonce = url.searchParams.get("nonce") ?? "";
    const proof = sign(null, Buffer.from(serverProofMessage(environmentId, nonce)), privateKey).toString("base64url");
    return JSON.stringify({ environmentId, label: "example", serverVersion: "0", protocolVersion: PROTOCOL_VERSION, publicKey, proof });
  };
  return { publicKey, describe };
};

// A relay's lists for a platform whose tests don't read them.
const noLinks = {
  environments: async () => ({ environments: [], organizationsUnavailable: false }),
  owners: async () => ({ userId: "user_example", owners: [] }),
};

const disconnected = (runtime: ReturnType<typeof createClientRuntime>, environmentId: string) =>
  new Promise<{ reason: string }>((resolve) => {
    const unsubscribe = runtime.store.subscribe((current) => {
      const connection = current.connections[environmentId];
      if (connection?.status !== "disconnected") return;
      unsubscribe();
      resolve(connection);
    });
  });

test("an address that answers as another environment never receives the saved token", async () => {
  const seen: string[] = [];
  const other = stubIdentity("someone-else");
  const impostor = createServer((request, response) => {
    seen.push(`${request.method} ${new URL(request.url ?? "/", "http://stub").pathname} ${request.headers.authorization ?? ""}`);
    const descriptor = other.describe(request);
    if (descriptor) {
      response.end(descriptor);
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
  const { port } = impostor.address() as AddressInfo;
  const saved: SavedEnvironment = {
    environmentId: "paired-one",
    label: "example",
    routes: [{ kind: "direct", url: `http://127.0.0.1:${port}` }],
    token: "rbx_secret",
    scopes: ["history:read"],
    pairedAt: new Date(0).toISOString(),
  };
  const runtime = createClientRuntime({ catalog: { list: async () => [saved], save: async () => {}, remove: async () => {} } });
  await runtime.load();
  const state = await disconnected(runtime, "paired-one");
  impostor.close();
  assert.equal(state.reason, "wrong_environment");
  assert.deepEqual(seen, [`GET ${DESCRIPTOR_PATH} `]);
});

test("an address that names the saved environment but can't sign with its pinned key never receives the token", async () => {
  const seen: string[] = [];
  const real = stubIdentity("paired-one");
  // Knows the environment's ID and public key, both public, but holds a key of its own.
  const impostor = stubIdentity("paired-one");
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${new URL(request.url ?? "/", "http://stub").pathname} ${request.headers.authorization ?? ""}`);
    response.end(impostor.describe(request) ?? "{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const saved: SavedEnvironment = {
    environmentId: "paired-one",
    label: "example",
    routes: [{ kind: "direct", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }],
    token: "rbx_secret",
    scopes: ["history:read"],
    pairedAt: new Date(0).toISOString(),
    serverPublicKey: real.publicKey,
  };
  const runtime = createClientRuntime({ catalog: { list: async () => [saved], save: async () => {}, remove: async () => {} } });
  await runtime.load();
  const state = await disconnected(runtime, "paired-one");
  server.close();
  assert.equal(state.reason, "server_unproven");
  assert.deepEqual(seen, [`GET ${DESCRIPTOR_PATH} `]);
});

test("a Connect route signs with the platform's proof key, so the renderer needs no WebCrypto of its own", async () => {
  const pairProofs: string[] = [];
  const identity = stubIdentity("env-1");
  const environment = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void response.end(descriptor);
    if (request.url === "/api/auth/pair") pairProofs.push(String(request.headers.dpop ?? ""));
    // Refusing ends the attempt; what matters is what was sent.
    response.statusCode = 401;
    response.end("{}");
  });
  await new Promise<void>((resolve) => environment.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(environment.address() as AddressInfo).port}`;
  const asked: string[] = [];
  const signed: string[] = [];
  const runtime = createClientRuntime({
    catalog: { list: async () => [], save: async () => {}, remove: async () => {} },
    connect: {
      status: async () => ({ relayUrl: "https://relay.example.com", signedIn: true }),
      signIn: async () => {},
      signOut: async () => {},
      ...noLinks,
      createProofKey: async () => ({ keyId: "key-1", thumbprint: "thumbprint-from-platform" }),
      prove: async (keyId, request) => {
        signed.push(`${keyId} ${request.method} ${new URL(request.url).pathname}`);
        return `proof-from-${keyId}`;
      },
      requestCredential: async (environmentId, thumbprint) => {
        asked.push(thumbprint);
        return { environmentId, httpBaseUrl: baseUrl, credential: "AAAAA-BBBBB-CCCCC-DDDDD", expiresAt: new Date(Date.now() + 60_000).toISOString() };
      },
    },
  });
  await runtime.addConnectRoute({ environmentId: "env-1", label: "example" }, "https://relay.example.com");
  await disconnected(runtime, "env-1");
  await runtime.remove("env-1");
  environment.close();
  assert.deepEqual(asked, ["thumbprint-from-platform"]);
  assert.deepEqual(signed, ["key-1 POST /api/auth/pair"]);
  assert.deepEqual(pairProofs, ["proof-from-key-1"]);
});

test("through Connect, a server that can't prove the key the relay pinned at link gets no credential; an older relay's answer, with no key, works as before", async () => {
  const identity = stubIdentity("env-1");
  const other = stubIdentity("env-1");
  const environment = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void response.end(descriptor);
    response.statusCode = 401;
    response.end("{}");
  });
  await new Promise<void>((resolve) => environment.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(environment.address() as AddressInfo).port}`;
  const credentialSent = async (environmentPublicKey: string | undefined) => {
    const sent: string[] = [];
    const runtime = createClientRuntime({
      catalog: { list: async () => [], save: async () => {}, remove: async () => {} },
      connect: {
        status: async () => ({ relayUrl: "https://relay.example.com", signedIn: true }),
        signIn: async () => {},
        signOut: async () => {},
        ...noLinks,
        createProofKey: async () => ({ keyId: "key-1", thumbprint: "thumbprint" }),
        prove: async (_keyId, request) => {
          sent.push(new URL(request.url).pathname);
          return "proof";
        },
        requestCredential: async (environmentId) => ({ environmentId, httpBaseUrl: baseUrl, credential: "AAAAA-BBBBB-CCCCC-DDDDD", expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      },
    });
    const linked = { environmentId: "env-1", label: "example", ...(environmentPublicKey === undefined ? {} : { environmentPublicKey }) };
    await runtime.addConnectRoute(linked, "https://relay.example.com");
    const { reason } = await disconnected(runtime, "env-1");
    await runtime.remove("env-1");
    return { reason, sent };
  };
  try {
    // The tunnel's hostname now reaches another machine, which proves its own key.
    assert.deepEqual(await credentialSent(other.publicKey), { reason: "server_unproven", sent: [] });
    // The pinned key, and a relay that sends none, both go on to redeem the credential.
    assert.deepEqual((await credentialSent(identity.publicKey)).sent, ["/api/auth/pair"]);
    assert.deepEqual((await credentialSent(undefined)).sent, ["/api/auth/pair"]);
  } finally {
    environment.close();
  }
});

// A platform whose relay never answers, for tests that only look at what the runtime saves.
const quietConnect = (requiresRelayPin: boolean) => ({
  requiresRelayPin,
  status: async () => ({ relayUrl: "https://relay.example.com", signedIn: true }),
  signOut: async () => {},
  ...noLinks,
  createProofKey: async () => ({ keyId: "key-1", thumbprint: "thumbprint" }),
  prove: async () => "proof",
  requestCredential: async () => Promise.reject(new Error("relay unreachable")),
});

test("a relay key that differs from the one pinned at pairing is refused and the saved environment left as it was; a matching one merges, and an unpinned one takes the relay's", async () => {
  const pairedKey = stubIdentity("paired").publicKey;
  const relayKey = stubIdentity("paired").publicKey;
  const base = { label: "example", token: null, scopes: ["history:read" as const], pairedAt: new Date(0).toISOString() };
  const direct = { kind: "direct", url: "http://127.0.0.1:9" } as const;
  const saved: ReadonlyArray<SavedEnvironment> = [
    { ...base, environmentId: "paired", routes: [direct], serverPublicKey: pairedKey },
    { ...base, environmentId: "unpinned", routes: [{ kind: "connect", relayUrl: "https://relay.example.com" }] },
  ];
  const writes: string[] = [];
  const runtime = createClientRuntime({ catalog: { list: async () => saved, save: async (environment) => void writes.push(environment.environmentId), remove: async () => {} }, connect: quietConnect(false) });
  await runtime.load();
  const paired = () => runtime.store.getState().environments.find((environment) => environment.environmentId === "paired");
  try {
    await assert.rejects(runtime.addConnectRoute({ environmentId: "paired", label: "example", environmentPublicKey: relayKey }, "https://relay.example.com"), { reason: "pin_conflict" });
    assert.deepEqual(paired(), saved[0]);
    assert.deepEqual(writes, [], "nothing saved, nothing re-pinned");

    const merged = await runtime.addConnectRoute({ environmentId: "paired", label: "example", environmentPublicKey: pairedKey }, "https://relay.example.com");
    assert.equal(merged?.serverPublicKey, pairedKey);
    assert.deepEqual(merged?.routes, [direct, { kind: "connect", relayUrl: "https://relay.example.com" }]);
    assert.equal((await runtime.addConnectRoute({ environmentId: "unpinned", label: "example", environmentPublicKey: relayKey }, "https://relay.example.com"))?.serverPublicKey, relayKey);
  } finally {
    await runtime.remove("paired");
    await runtime.remove("unpinned");
  }
});

test("a saved environment with its own route and no pin proves its key there before a link is added, and the relay's key never stands in for it", async () => {
  const relayUrl = "https://relay.example.com";
  const identity = stubIdentity("env-1");
  const server = createServer((request, response) => void response.end(identity.describe(request) ?? "{}"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const reachable = { kind: "direct", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as const;
  const unpinned = (routes: SavedEnvironment["routes"]): SavedEnvironment => ({ environmentId: "env-1", label: "example", routes, token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString() });
  const loaded = async (environment: SavedEnvironment) => {
    const runtime = createClientRuntime({ catalog: { list: async () => [environment], save: async () => {}, remove: async () => {} }, connect: quietConnect(false) });
    await runtime.load();
    return runtime;
  };
  const pinOf = (runtime: Awaited<ReturnType<typeof loaded>>) => runtime.store.getState().environments[0]?.serverPublicKey;
  const linked = (environmentPublicKey: string) => ({ environmentId: "env-1", label: "example", environmentPublicKey });
  try {
    // An impostor's key under the same ID: the saved one's own key is pinned, and the link refused.
    const impostor = await loaded(unpinned([reachable]));
    await assert.rejects(impostor.addConnectRoute(linked(stubIdentity("env-1").publicKey), relayUrl), { reason: "pin_conflict" });
    assert.equal(pinOf(impostor), identity.publicKey);
    await impostor.remove("env-1");

    const honest = await loaded(unpinned([reachable]));
    assert.deepEqual((await honest.addConnectRoute(linked(identity.publicKey), relayUrl))?.routes, [reachable, { kind: "connect", relayUrl }]);
    await honest.remove("env-1");

    // Its own route doesn't answer: nothing is confirmed, so nothing is added or pinned.
    const away = await loaded(unpinned([{ kind: "direct", url: "http://127.0.0.1:9" }]));
    await assert.rejects(away.addConnectRoute(linked(identity.publicKey), relayUrl), { reason: "key_unconfirmed" });
    assert.equal(pinOf(away), undefined);
    assert.equal(away.store.getState().environments[0]?.routes.length, 1);
    await away.remove("env-1");
  } finally {
    server.close();
  }
});

test("a change the catalog refuses because the environment was forgotten elsewhere leaves it forgotten here, with no pin or link held that was never saved", async () => {
  const relayUrl = "https://relay.example.com";
  const identity = stubIdentity("env-1");
  const server = createServer((request, response) => void response.end(identity.describe(request) ?? "{}"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const reachable = { kind: "direct", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as const;
  // As the hosted catalog does when another tab forgot the pairing: it drops it, then refuses.
  const forgottenElsewhere = async (environment: SavedEnvironment) => {
    let forgotten = (_environmentId: string) => {};
    const runtime = createClientRuntime({
      catalog: {
        list: async () => [environment],
        save: async (saved) => {
          forgotten(saved.environmentId);
          throw new Error("Another tab of this app forgot or paired this environment again.");
        },
        remove: async () => {},
        onForgotten: (listener) => void (forgotten = listener),
      },
      connect: quietConnect(false),
    });
    await runtime.load();
    return runtime;
  };
  const base = { environmentId: "env-1", label: "example", routes: [reachable], token: null, scopes: ["history:read" as const], pairedAt: new Date(0).toISOString() };
  const linked = { environmentId: "env-1", label: "example", environmentPublicKey: identity.publicKey };
  try {
    // Pinning its key on the way to the link.
    const unpinned = await forgottenElsewhere(base);
    assert.equal(await unpinned.addConnectRoute(linked, relayUrl), undefined);
    assert.deepEqual([unpinned.store.getState().environments, unpinned.store.getState().connections], [[], {}]);

    // Adding the link itself.
    const pinned = await forgottenElsewhere({ ...base, serverPublicKey: identity.publicKey });
    await assert.rejects(pinned.addConnectRoute(linked, relayUrl), /Another tab/);
    assert.deepEqual([pinned.store.getState().environments, pinned.store.getState().connections], [[], {}]);
  } finally {
    server.close();
  }
});

test("confirming a saved environment's key takes a round trip: one forgotten meanwhile stays forgotten, an edit made meanwhile is kept, and a pin set meanwhile is never replaced", async () => {
  const relayUrl = "https://relay.example.com";
  const identity = stubIdentity("env-1");
  // Holds each descriptor answer until the test lets it go.
  let release = () => {};
  const server = createServer((request, response) => {
    const descriptor = identity.describe(request) ?? "{}";
    release = () => void response.end(descriptor);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const route = { kind: "direct", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as const;
  const environment: SavedEnvironment = { environmentId: "env-1", label: "example", routes: [route], token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString() };
  const linked = { environmentId: "env-1", label: "example", environmentPublicKey: identity.publicKey };
  const asked = () => new Promise<void>((resolve) => server.once("request", () => setImmediate(resolve)));
  try {
    const writes: SavedEnvironment[] = [];
    const runtime = createClientRuntime({ catalog: { list: async () => [environment], save: async (saved) => void writes.push(saved), remove: async () => {} }, connect: quietConnect(false) });
    await runtime.load();
    const confirming = asked();
    const adding = runtime.addConnectRoute(linked, relayUrl);
    await confirming;
    await runtime.remove("env-1");
    release();
    assert.equal(await adding, undefined);
    assert.deepEqual(runtime.store.getState().environments, []);
    assert.deepEqual(writes, [], "nothing written back");

    const edited = createClientRuntime({ catalog: { list: async () => [environment], save: async () => {}, remove: async () => {} }, connect: quietConnect(false) });
    await edited.load();
    const again = asked();
    const addingAgain = edited.addConnectRoute(linked, relayUrl);
    await again;
    edited.store.setState({ environments: [{ ...environment, label: "renamed" }] });
    release();
    const added = await addingAgain;
    assert.deepEqual([added?.label, added?.serverPublicKey, added?.routes.length], ["renamed", identity.publicKey, 2]);
    await edited.remove("env-1");

    // Forgotten and paired again meanwhile, with another key: that pin stands, and the link,
    // which holds the old address's key, is refused against it; one holding the new key merges.
    const repaired = createClientRuntime({ catalog: { list: async () => [environment], save: async () => {}, remove: async () => {} }, connect: quietConnect(false) });
    await repaired.load();
    const newKey = stubIdentity("env-1").publicKey;
    const third = asked();
    const addingOld = repaired.addConnectRoute(linked, relayUrl);
    await third;
    await repaired.remove("env-1");
    repaired.store.setState({ environments: [{ ...environment, routes: [{ kind: "direct", url: "http://127.0.0.1:9" }], serverPublicKey: newKey }] });
    release();
    await assert.rejects(addingOld, { reason: "pin_conflict" });
    assert.equal(repaired.store.getState().environments[0]?.serverPublicKey, newKey);
    assert.equal((await repaired.addConnectRoute({ ...linked, environmentPublicKey: newKey }, relayUrl))?.serverPublicKey, newKey);
    await repaired.remove("env-1");
  } finally {
    server.close();
  }
});

test("a machine linked personally and through an organization is one environment, with one route through each link", async () => {
  const relayUrl = "https://relay.example.com";
  const org = { kind: "org", id: "org_example" } as const;
  const key = stubIdentity("env-1").publicKey;
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {} }, connect: quietConnect(false) });
  // As the relay lists it under each owner, a personal link both with an owner and, older, without.
  for (const owner of [undefined, org, { kind: "user", id: "user_example" } as const, org]) {
    await runtime.addConnectRoute({ environmentId: "env-1", label: "example", environmentPublicKey: key, role: "member", ...(owner === undefined ? {} : { owner }) }, relayUrl);
  }
  const [saved, ...others] = runtime.store.getState().environments;
  await runtime.remove("env-1");
  assert.deepEqual([saved?.routes, others], [[{ kind: "connect", relayUrl }, { kind: "connect", relayUrl, owner: org, role: "member" }], []]);
});

test("routes are tried by what they are, and the environment stops only once every route has failed for good, with its own link's reason", async () => {
  const relayUrl = "https://relay.example.com";
  const pinned = stubIdentity("env-1");
  // Another machine answering at the tunnel, which can't prove the pinned key.
  const other = stubIdentity("env-1");
  const server = createServer((request, response) => void response.end(other.describe(request) ?? "{}"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const asked: Array<string | undefined> = [];
  const connect = {
    ...quietConnect(false),
    // The person's own link reaches the other machine; they've left one organization, and the
    // other's admin removed the machine.
    requestCredential: async (environmentId: string, _thumbprint: string, owner?: OrgOwner) => {
      asked.push(owner?.id);
      if (owner?.id === "org_admin") throw new Error("The relay refused the request: environment_link_not_found (403).");
      if (owner !== undefined) throw new Error("The relay refused the request: not_a_member (403).");
      return { environmentId, httpBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, credential: "AAAAA-BBBBB-CCCCC-DDDDD", expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
  };
  // Saved in the order they were added: a member's link, an admin's, then the person's own.
  const routes: SavedEnvironment["routes"] = [
    { kind: "connect", relayUrl, owner: { kind: "org", id: "org_member" }, role: "member" },
    { kind: "connect", relayUrl, owner: { kind: "org", id: "org_admin" }, role: "admin" },
    { kind: "connect", relayUrl },
  ];
  const saved: SavedEnvironment = { environmentId: "env-1", label: "example", routes, token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString(), serverPublicKey: pinned.publicKey };
  const runtime = createClientRuntime({ catalog: { list: async () => [saved], save: async () => {}, remove: async () => {} }, connect });
  try {
    const stopped = disconnected(runtime, "env-1");
    await runtime.load();
    const state = await stopped;
    assert.deepEqual(asked, [undefined, "org_admin", "org_member"]);
    assert.deepEqual(state, { ...state, reason: "server_unproven", retryAt: null });
  } finally {
    await runtime.remove("env-1");
    server.close();
  }
});

test("where the platform follows the relay's list, a Connect route it no longer holds is forgotten, except an organization's while organizations can't be read", async () => {
  const relayUrl = "https://relay.example.com";
  const org = { kind: "org", id: "org_example" } as const;
  const environment = (environmentId: string, routes: SavedEnvironment["routes"]): SavedEnvironment => ({ environmentId, label: "example", routes, token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString() });
  const saved = [
    environment("env-own", [{ kind: "connect", relayUrl }]),
    environment("env-both", [{ kind: "connect", relayUrl }, { kind: "connect", relayUrl, owner: org, role: "member" }]),
    environment("env-elsewhere", [{ kind: "connect", relayUrl: "https://other.example.com" }]),
  ];
  const kept = async (followsRelayList: boolean, organizationsUnavailable: boolean) => {
    const runtime = createClientRuntime({ catalog: { list: async () => saved, save: async () => {}, remove: async () => {} }, connect: { ...quietConnect(false), followsRelayList } });
    await runtime.load();
    // The relay now lists only env-both, through the person's own link.
    await runtime.forgetUnlisted({ environments: [{ environmentId: "env-both", label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z" }], organizationsUnavailable }, relayUrl);
    const left = Object.fromEntries(runtime.store.getState().environments.map((each) => [each.environmentId, each.routes.length]));
    await Promise.all(saved.map((each) => runtime.remove(each.environmentId)));
    return left;
  };
  assert.deepEqual(await kept(true, false), { "env-both": 1, "env-elsewhere": 1 });
  assert.deepEqual(await kept(true, true), { "env-both": 2, "env-elsewhere": 1 });
  assert.deepEqual(await kept(false, false), { "env-own": 1, "env-both": 2, "env-elsewhere": 1 });
});

test("a change the catalog fails to save doesn't stop the relay's list from taking out the rest, and the failure is reported after", async () => {
  const relayUrl = "https://relay.example.com";
  const environment = (environmentId: string, routes: SavedEnvironment["routes"]): SavedEnvironment => ({ environmentId, label: "example", routes, token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString() });
  const saved = [
    environment("env-paired", [{ kind: "direct", url: "http://127.0.0.1:9" }, { kind: "connect", relayUrl }]),
    environment("env-connect", [{ kind: "connect", relayUrl }]),
  ];
  const full = new Error("storage full");
  const runtime = createClientRuntime({
    catalog: { list: async () => saved, save: async () => Promise.reject(full), remove: async () => {} },
    connect: { ...quietConnect(false), followsRelayList: true },
  });
  await runtime.load();
  await assert.rejects(runtime.forgetUnlisted({ environments: [], organizationsUnavailable: false }, relayUrl), full);
  assert.deepEqual(runtime.store.getState().environments.map((each) => each.environmentId), ["env-paired"]);
  await runtime.remove("env-paired");
});

test("the relay's list changes each environment as it is when its turn comes: one forgotten meanwhile stays forgotten, and an edit made meanwhile is kept", async () => {
  const relayUrl = "https://relay.example.com";
  const environment = (environmentId: string): SavedEnvironment => ({ environmentId, label: "example", routes: [{ kind: "direct", url: "http://127.0.0.1:9" }, { kind: "connect", relayUrl }], token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString() });
  const saves: SavedEnvironment[] = [];
  let release = () => {};
  let firstSave = () => {};
  const held = new Promise<void>((resolve) => (firstSave = resolve));
  const runtime = createClientRuntime({
    catalog: {
      list: async () => ["env-a", "env-b", "env-c"].map(environment),
      save: (saved) => {
        saves.push(saved);
        if (saves.length > 1) return Promise.resolve();
        firstSave();
        return new Promise<void>((resolve) => (release = resolve));
      },
      remove: async () => {},
    },
    connect: { ...quietConnect(false), followsRelayList: true },
  });
  await runtime.load();
  const forgetting = runtime.forgetUnlisted({ environments: [], organizationsUnavailable: false }, relayUrl);
  await held;
  runtime.store.setState((state) => ({ environments: state.environments.map((each) => (each.environmentId === "env-b" ? { ...each, label: "renamed" } : each)) }));
  await runtime.remove("env-c");
  release();
  await forgetting;
  assert.deepEqual(saves.map((each) => [each.environmentId, each.label, each.routes.length]), [["env-a", "example", 1], ["env-b", "renamed", 1]]);
  assert.deepEqual(runtime.store.getState().environments.map((each) => each.environmentId), ["env-a", "env-b"]);
  await Promise.all(["env-a", "env-b"].map((each) => runtime.remove(each)));
});

test("no host a relay names stops the other routes, whatever it says it speaks", async () => {
  const listen = async (server: ReturnType<typeof createServer>) => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  // The direct route's server, down for now: it drops every connection.
  let directTries = 0;
  const direct = createServer((request) => {
    directTries += 1;
    request.socket.destroy();
  });
  // The hosts the relay names. One is another machine, speaking another protocol.
  const other = stubIdentity("env-1");
  const otherProtocol = createServer((request, response) => {
    const descriptor = other.describe(request);
    response.end(descriptor === null ? "{}" : JSON.stringify({ ...JSON.parse(descriptor), protocolVersion: PROTOCOL_VERSION + 1 }));
  });
  // The other passes the real environment's proof through, then answers the credential with junk.
  const real = stubIdentity("env-1");
  const forwarding = createServer((request, response) => response.end(real.describe(request) ?? "{}"));
  const [directUrl, otherProtocolUrl, forwardingUrl] = [await listen(direct), await listen(otherProtocol), await listen(forwarding)];
  try {
    // Pinned, the first host can't prove the pin; unpinned, as the desktop keeps one from an older
    // relay, it says it's incompatible. The second proves the pin.
    const cases = [
      { hostUrl: otherProtocolUrl, pin: { serverPublicKey: stubIdentity("env-1").publicKey } },
      { hostUrl: otherProtocolUrl, pin: {} },
      { hostUrl: forwardingUrl, pin: { serverPublicKey: real.publicKey } },
    ];
    for (const { hostUrl, pin } of cases) {
      directTries = 0;
      let relayAsks = 0;
      const connect = {
        ...quietConnect(false),
        requestCredential: async (environmentId: string) => {
          relayAsks += 1;
          return { environmentId, httpBaseUrl: hostUrl, credential: "AAAAA-BBBBB-CCCCC-DDDDD", expiresAt: new Date(Date.now() + 60_000).toISOString() };
        },
      };
      const routes: SavedEnvironment["routes"] = [
        { kind: "direct", url: directUrl },
        { kind: "connect", relayUrl: "https://relay.example.com", owner: { kind: "org", id: "org_example" }, role: "member" },
      ];
      const saved: SavedEnvironment = { environmentId: "env-1", label: "example", routes, token: "rbx_secret", scopes: ["history:read"], pairedAt: new Date(0).toISOString(), ...pin };
      const runtime = createClientRuntime({ catalog: { list: async () => [saved], save: async () => {}, remove: async () => {} }, connect });
      await runtime.load();
      const deadline = Date.now() + 8_000;
      const settled = () => directTries >= 3 && runtime.store.getState().connections["env-1"]?.status === "disconnected";
      while (!settled() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      const state = runtime.store.getState().connections["env-1"];
      await runtime.remove("env-1");
      // The direct route keeps being tried, and the relay's host was asked for once.
      assert.deepEqual([directTries >= 3, relayAsks, state?.status === "disconnected" ? state.retryAt !== null : state?.status], [true, 1, true]);
    }
  } finally {
    direct.close();
    otherProtocol.close();
    forwarding.close();
  }
});

test("a platform that keeps no pins refuses a linked environment the relay sent without one, and the relay's other links still add", async () => {
  const key = stubIdentity("env-1").publicKey;
  const listed = { label: "example", httpBaseUrl: "https://rbx-1.example.com", linkedAt: "2026-12-01T00:00:00Z" };
  // As the relay lists them: one this build can't read is left out before the pin is ever checked.
  const [unpinned, pinned, ...rest] = Schema.decodeUnknownSync(LinkedEnvironments)([
    { ...listed, environmentId: "env-0", owner: { kind: "team", id: "team_1" }, environmentPublicKey: key },
    { ...listed, environmentId: "env-2" },
    { ...listed, environmentId: "env-1", environmentPublicKey: key },
  ]);
  assert.deepEqual([unpinned?.environmentId, pinned?.environmentId, rest], ["env-2", "env-1", []]);
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {} }, connect: quietConnect(true) });
  await assert.rejects(runtime.addConnectRoute(unpinned!, "https://relay.example.com"), { reason: "relay_unpinned" });
  assert.deepEqual(runtime.store.getState().environments, []);
  assert.equal((await runtime.addConnectRoute(pinned!, "https://relay.example.com"))?.serverPublicKey, key);
  await runtime.remove("env-1");
});

test("pairing never replaces a saved environment, and refuses a session for another environment than the one that answered", async () => {
  const pairs: string[] = [];
  const identity = stubIdentity("env-a");
  // Answers as "env-a", but its pairing hands back a session for "env-b".
  const hostile = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void response.end(descriptor);
    pairs.push(request.url ?? "");
    response.end(JSON.stringify({ environmentId: "env-b", token: "rbx_x", scopes: ["history:read"] }));
  });
  await new Promise<void>((resolve) => hostile.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(hostile.address() as AddressInfo).port}`;
  const saved: SavedEnvironment[] = [];
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async (environment) => void saved.push(environment), remove: async () => {} } });
  await runtime.load();
  const reason = (promise: Promise<unknown>) => promise.then(() => "paired", (error: { reason?: string }) => error.reason);

  assert.equal(await reason(runtime.pairDirect(url, "AAAAA-BBBBB-CCCCC-DDDDD", "test")), "wrong_environment");
  assert.deepEqual(saved, []);

  // With "env-a" already saved, pairing at an address that answers as it is refused before a code is spent.
  runtime.store.setState({ environments: [{ environmentId: "env-a", label: "example", routes: [{ kind: "direct", url: "http://127.0.0.1:9" }], token: "rbx_old", scopes: ["history:read"], pairedAt: new Date(0).toISOString() }] });
  pairs.length = 0;
  assert.equal(await reason(runtime.pairDirect(url, "AAAAA-BBBBB-CCCCC-DDDDD", "test")), "already_paired");
  // Saved with another key, the server at this address is a second machine claiming its identity.
  const [first] = runtime.store.getState().environments;
  runtime.store.setState({ environments: [{ ...first!, serverPublicKey: stubIdentity("env-a").publicKey }] });
  assert.equal(await reason(runtime.pairDirect(url, "AAAAA-BBBBB-CCCCC-DDDDD", "test")), "pin_conflict");
  runtime.store.setState({ environments: [{ ...first!, serverPublicKey: identity.publicKey }] });
  assert.equal(await reason(runtime.pairDirect(url, "AAAAA-BBBBB-CCCCC-DDDDD", "test")), "already_paired");
  assert.deepEqual(pairs, []);
  hostile.close();
});

test("pairing without a keychain is refused before the code is spent", async () => {
  const pairs: string[] = [];
  const identity = stubIdentity("env-a");
  const server = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void response.end(descriptor);
    pairs.push(request.url ?? "");
    response.end(JSON.stringify({ environmentId: "env-a", token: "rbx_x", scopes: ["history:read"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {}, canSaveTokens: async () => false } });
  await runtime.load();
  const reason = await runtime.pairDirect(url, "AAAAA-BBBBB-CCCCC-DDDDD", "test").then(() => "paired", (error: { reason?: string }) => error.reason);
  server.close();
  assert.equal(reason, "no_keychain");
  assert.deepEqual(pairs, []);
});

test("a pairing reports what it saw as it saw it, and one cancelled before the server proved itself spends no code and saves nothing", async () => {
  const pairs: string[] = [];
  const identity = stubIdentity("env-a");
  let holdDescriptor = false;
  const server = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void (holdDescriptor ? undefined : response.end(descriptor));
    pairs.push(request.url ?? "");
    response.end(JSON.stringify({ environmentId: "env-a", token: "rbx_x", scopes: ["history:read"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const saved: SavedEnvironment[] = [];
  const ssh = {
    openTunnel: async () => ({ baseUrl: url }),
    closeTunnel: async () => {},
    fetchPairingCode: async () => ({ code: "AAAAA-BBBBB-CCCCC-DDDDD", environmentId: "env-a" }),
  };
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async (environment) => void saved.push(environment), remove: async () => {} }, ssh });
  await runtime.load();

  holdDescriptor = true;
  const controller = new AbortController();
  const seen: string[] = [];
  const route = { kind: "ssh", host: "example", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" } as const;
  const cancelled = runtime.pairSsh(route, null, "test", { signal: controller.signal, onProgress: (progress) => seen.push(progress.step) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  await assert.rejects(cancelled);
  assert.deepEqual(seen, ["code"]);
  assert.deepEqual(pairs, []);
  assert.deepEqual(saved, []);

  holdDescriptor = false;
  const progress: unknown[] = [];
  const paired = await runtime.pairSsh(route, null, "test", { onProgress: (step) => progress.push(step) });
  assert.deepEqual(progress, [{ step: "code" }, { step: "found", serverVersion: "0" }]);
  assert.equal(paired.environmentId, "env-a");
  assert.equal(pairs.length, 1);
  await runtime.remove("env-a");
  server.closeAllConnections();
  server.close();
});

test("a pairing over a numbered name whose machine proved the key known for its root's name saves the route under that name, and drops the forward's listing under the numbered name", async () => {
  const identity = stubIdentity("env-a");
  const server = createServer((request, response) => response.end(identity.describe(request) ?? JSON.stringify({ environmentId: "env-a", token: "rbx_x", scopes: ["history:read"] })));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const saved: SavedEnvironment[] = [];
  const ssh = {
    openTunnel: async (route: { readonly host: string }) => (route.host === "user@example-2.local" ? { baseUrl: url, host: "user@example.local" } : { baseUrl: url }),
    closeTunnel: async (route: { readonly host: string }) => void closed.push(route.host),
    fetchPairingCode: async () => ({ code: "AAAAA-BBBBB-CCCCC-DDDDD", environmentId: "env-a" }),
  };
  const closed: string[] = [];
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async (environment) => void saved.push(environment), remove: async () => {} }, ssh });
  await runtime.load();
  const numbered = { kind: "ssh", host: "user@example-2.local", sshPort: 2222, remotePort: 4517, serverCommand: "runnerbox" } as const;
  try {
    await runtime.pairSsh(numbered, null, "test");
    assert.deepEqual(saved[0]?.routes, [{ ...numbered, host: "user@example.local" }]);
    // Desktop main keeps a forward while any name lists it, so the saved route's stays.
    assert.deepEqual(closed, ["user@example-2.local"]);
    await assert.rejects(runtime.pairSsh(numbered, null, "test"));
    assert.deepEqual(closed, ["user@example-2.local", "user@example-2.local"]);
  } finally {
    await runtime.remove("env-a");
    server.closeAllConnections();
    server.close();
  }
});

test("a first pairing over a numbered name that fails closes its forward under both names it's listed by", async () => {
  const identity = stubIdentity("env-a");
  // The server proves itself, then refuses the code.
  const server = createServer((request, response) => {
    const described = identity.describe(request);
    response.statusCode = described === null || described === undefined ? 401 : 200;
    response.end(described ?? "{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const closed: string[] = [];
  const ssh = {
    openTunnel: async () => ({ baseUrl: url, host: "example.local" }),
    closeTunnel: async (route: { readonly host: string }) => void closed.push(route.host),
    fetchPairingCode: async () => ({ code: "AAAAA-BBBBB-CCCCC-DDDDD", environmentId: "env-a" }),
  };
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {} }, ssh });
  await runtime.load();
  try {
    await assert.rejects(runtime.pairSsh({ kind: "ssh", host: "example-2.local", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" }, null, "test"));
    assert.deepEqual(closed.toSorted(), ["example-2.local", "example.local"]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("pairing a saved machine again by its numbered name, over a forward of its own, closes that forward when it fails", async () => {
  const identity = stubIdentity("env-a");
  const server = createServer((request, response) => response.end(identity.describe(request) ?? JSON.stringify({ environmentId: "env-a", token: "rbx_x", scopes: ["history:read"] })));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = { kind: "ssh", host: "example.local", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" } as const;
  const closed: string[] = [];
  const ssh = {
    openTunnel: async (route: { readonly host: string }) => (route.host === "example-2.local" ? { baseUrl: url, host: "example.local" } : { baseUrl: url }),
    closeTunnel: async (route: { readonly host: string }) => void closed.push(route.host),
    fetchPairingCode: async () => ({ code: "AAAAA-BBBBB-CCCCC-DDDDD", environmentId: "env-a" }),
  };
  const saved = { environmentId: "env-a", label: "example", routes: [base], token: "rbx_x", scopes: ["history:read"], pairedAt: "2027-01-01T00:00:00.000Z" } satisfies SavedEnvironment;
  const runtime = createClientRuntime({ catalog: { list: async () => [saved], save: async () => {}, remove: async () => {} }, ssh });
  await runtime.load();
  try {
    await assert.rejects(runtime.pairSsh({ ...base, host: "example-2.local" }, null, "test"));
    assert.ok(closed.includes("example-2.local"));
  } finally {
    await runtime.remove("env-a");
    server.closeAllConnections();
    server.close();
  }
});

test("cancelling a pairing while its code is fetched over SSH cancels that fetch by its number; one cancelled first never fetches, and a cancel after it ends sends nothing", async () => {
  const fetched: number[] = [];
  const cancelled: number[] = [];
  let answer: (() => void) | null = null;
  const ssh = {
    // Past the fetch, the forward waits until the pairing is cancelled.
    openTunnel: () => new Promise<never>(() => {}),
    closeTunnel: async () => {},
    // Plain data only: this crosses the desktop app's bridge.
    fetchPairingCode: (_route: unknown, fetchId?: number) =>
      new Promise<{ code: string; environmentId: string }>((resolve) => {
        fetched.push(fetchId ?? -1);
        answer = () => resolve({ code: "AAAAA-BBBBB-CCCCC-DDDDD", environmentId: "env-a" });
      }),
    cancelPairingCode: async (fetchId: number) => void cancelled.push(fetchId),
  };
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {} }, ssh });
  await runtime.load();
  const route = { kind: "ssh", host: "example.local", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" } as const;

  const during = new AbortController();
  const pairing = runtime.pairSsh(route, null, "test", { signal: during.signal });
  during.abort();
  await assert.rejects(pairing);
  assert.deepEqual([fetched, cancelled], [[1], [1]]);

  const before = new AbortController();
  before.abort();
  await assert.rejects(runtime.pairSsh(route, null, "test", { signal: before.signal }));
  assert.deepEqual(fetched, [1], "never fetched");

  // The code comes back, then the pairing is cancelled while its forward opens.
  const afterwards = new AbortController();
  const next = runtime.pairSsh(route, null, "test", { signal: afterwards.signal });
  await new Promise((resolve) => setTimeout(resolve, 10));
  answer!();
  await new Promise((resolve) => setTimeout(resolve, 10));
  afterwards.abort();
  await assert.rejects(next);
  assert.deepEqual([fetched, cancelled], [[1, 2], [1]]);
});

test("looking for a server sends no credential, and finds one only once it proves its key", async () => {
  const seen: string[] = [];
  const identity = stubIdentity("env-a");
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${new URL(request.url ?? "/", "http://stub").pathname} ${request.headers.authorization ?? ""}`);
    response.end(identity.describe(request) ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {} } });
  assert.deepEqual(await runtime.lookFor(url, 1000), { serverVersion: "0" });
  assert.deepEqual(seen, [`GET ${DESCRIPTOR_PATH} `]);
  server.close();
  assert.equal(await runtime.lookFor(url, 1000), null);
});

test("an SSH pairing that saves nothing, cancelled or failed, closes its forward, unless a saved environment uses the same one", async () => {
  const identity = stubIdentity("env-a");
  let holdDescriptor = false;
  let acceptCode = false;
  const server = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void (holdDescriptor ? undefined : response.end(descriptor));
    if (!acceptCode) {
      response.statusCode = 401;
      return void response.end(JSON.stringify({ error: "pairing_rejected" }));
    }
    response.end(JSON.stringify({ environmentId: "env-a", token: "rbx_x", scopes: ["history:read"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const closed: string[] = [];
  const ssh = {
    openTunnel: async () => ({ baseUrl: url }),
    closeTunnel: async (route: { readonly host: string }) => void closed.push(route.host),
    fetchPairingCode: async () => ({ code: "AAAAA-BBBBB-CCCCC-DDDDD", environmentId: "env-a" }),
  };
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {} }, ssh });
  await runtime.load();
  const route = { kind: "ssh", host: "example.invalid", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" } as const;

  // Cancelled while the server hasn't answered.
  holdDescriptor = true;
  const controller = new AbortController();
  const cancelled = runtime.pairSsh(route, null, "test", { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  await assert.rejects(cancelled);
  assert.deepEqual(closed, ["example.invalid"]);

  // Failed once the code was refused.
  holdDescriptor = false;
  await assert.rejects(runtime.pairSsh(route, null, "test"));
  assert.deepEqual(closed, ["example.invalid", "example.invalid"]);

  // Paired, the forward stays for the saved environment, and pairing it again, which fails, leaves it.
  acceptCode = true;
  await runtime.pairSsh(route, null, "test");
  await assert.rejects(runtime.pairSsh(route, null, "test"));
  assert.equal(closed.length, 2);
  await runtime.remove("env-a");
  server.closeAllConnections();
  server.close();
});

test("pairing while the catalog can't be used is refused before the code is spent, and says why", async () => {
  const pairs: string[] = [];
  const identity = stubIdentity("env-a");
  const server = createServer((request, response) => {
    const descriptor = identity.describe(request);
    if (descriptor) return void response.end(descriptor);
    pairs.push(request.url ?? "");
    response.end(JSON.stringify({ environmentId: "env-a", token: "rbx_x", scopes: ["history:read"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let problem: string | null = null;
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async () => {}, remove: async () => {}, problem: async () => problem } });
  await runtime.load();
  assert.equal(runtime.store.getState().catalogProblem, null);
  problem = "The file can't be read.";
  const reason = await runtime.pairDirect(url, "AAAAA-BBBBB-CCCCC-DDDDD", "test").then(() => "paired", (error: { reason?: string }) => error.reason);
  server.close();
  assert.equal(reason, "catalog_unusable");
  assert.equal(runtime.store.getState().catalogProblem, "The file can't be read.");
  assert.deepEqual(pairs, []);
});

test("a forget the catalog refuses leaves the environment listed and still connecting, and the failure is the caller's", async () => {
  let asked = 0;
  const server = createServer((_request, response) => {
    asked++;
    response.writeHead(503).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const saved: SavedEnvironment = { environmentId: "env-a", label: "example", routes: [{ kind: "direct", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }], token: "rbx_x", scopes: ["history:read"], pairedAt: new Date(0).toISOString() };
  let refusing = true;
  const runtime = createClientRuntime({
    catalog: {
      list: async () => [saved],
      save: async () => {},
      remove: async () => {
        if (refusing) throw new Error("The file can't be read.");
      },
      problem: async () => (refusing ? "The file can't be read." : null),
    },
  });
  await runtime.load();
  await assert.rejects(runtime.remove("env-a"), /can't be read/);
  const before = asked;
  await new Promise((resolve) => setTimeout(resolve, 300));
  server.close();
  assert.deepEqual(runtime.store.getState().environments.map((environment) => environment.environmentId), ["env-a"]);
  assert.equal(runtime.store.getState().catalogProblem, "The file can't be read.");
  assert.ok(asked > before, "it's reached again, not left listed with its connection stopped");
  refusing = false;
  await runtime.remove("env-a");
});

test("setting an unreadable catalog aside lists it again, so no machine stays connected that the list doesn't have", async () => {
  const saved: SavedEnvironment = { environmentId: "env-a", label: "example", routes: [{ kind: "direct", url: "http://127.0.0.1:9" }], token: "rbx_x", scopes: ["history:read"], pairedAt: new Date(0).toISOString() };
  let stored: SavedEnvironment[] = [saved];
  const runtime = createClientRuntime({
    catalog: {
      list: async () => stored,
      save: async () => {},
      remove: async () => {},
      problem: async () => (stored.length > 0 ? "The file can't be read." : null),
      setAside: async () => {
        stored = [];
        return "/tmp/environments.unreadable-2026-12-25T10-00-00.json";
      },
    },
  });
  await runtime.load();
  assert.equal(await runtime.setAsideCatalog(), "/tmp/environments.unreadable-2026-12-25T10-00-00.json");
  assert.deepEqual(runtime.store.getState().environments, []);
  assert.deepEqual(runtime.store.getState().connections, {});
  assert.equal(runtime.store.getState().catalogProblem, null);
});
