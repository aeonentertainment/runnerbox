import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createClientRuntime, issueTicket, openSession, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import { generateSigningKeyPair, signJwt } from "@runnerbox/connect/jwt";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import { CONNECT_TYP, environmentAudience } from "@runnerbox/contracts";
import { ensureTunnel } from "@runnerbox/server/src/cloud/connector.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "@runnerbox/server/src/testing/githubSession.ts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { DeliveryCounts } from "./githubForward.ts";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { fakeGitHub } from "./testing/fakeGitHub.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { serveFetch } from "./testing/serveFetch.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// The whole Connect exchange, locally: a real runnerbox server, the relay's fetch handler over
// HTTP with D1 on node:sqlite, the server's own link code, and a client with a proof key. Clerk
// and Cloudflare are fakes, and so is GitHub's API. Nothing reaches the internet.

let server: Awaited<ReturnType<typeof startTestServer>>;
let relayHttp: Awaited<ReturnType<typeof serveFetch>>;
let relay: ReturnType<typeof createRelay>;
let store: ReturnType<typeof createStore>;
let tunnels: ReturnType<typeof fakeTunnels>;
let relayConfig: Parameters<typeof createRelay>[0]["config"];
// Every request the relay sends to an environment goes through here, so a test can watch or
// replace what the environment says.
let toEnvironment: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init);
const sentToEnvironment: string[] = [];

before(async () => {
  server = await startTestServer();
  const keys = await generateSigningKeyPair();
  store = createStore(sqliteD1(), Date.now);
  // The fake tunnel delivers to the server's tunnel-facing listener, as cloudflared will.
  tunnels = fakeTunnels(() => server.tunnelBaseUrl);
  relayConfig = {
      issuer: "https://relay.example.com",
      signingPrivateKey: keys.privateKey,
      signingPublicKey: keys.publicKey,
      clerkFrontendApi: "clerk.example.com",
      cliClientId: "cli",
      desktopClientId: "desktop",
      tunnelBaseDomain: "connect.example.com",
      requireHttps: false,
      cleanupMode: "off",
  };
  relay = createRelay({
    config: relayConfig,
    store,
    identity: fakeIdentity({ "token-alice": "user_alice", "token-bob": "user_bob" }),
    tunnels: tunnels.provider,
    now: Date.now,
    fetch: async (input, init) => {
      if (typeof init?.body === "string") sentToEnvironment.push(init.body);
      return toEnvironment(input, init);
    },
  });
  relayHttp = await serveFetch((request) => relay.fetch(request));
  // `link` checks the relay URL is HTTPS in the CLI; the service itself takes any.
  // The bounds are the CLI's defaults: admins may change review settings, for no account.
  await Effect.runPromise(server.cloudLink.link({ relayUrl: relayHttp.url, accessToken: "token-alice", userId: "user_alice", tunnelPort: server.tunnelPort, policy: { membersOnly: false, githubAccounts: [] } }));
});

after(async () => {
  await relayHttp.close();
  await server.close();
});

const client = () => relayClient(relayHttp.url);
// The test server's own ID; another test links a second, made-up environment for the same user.
const environmentId = async () => ((await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string }).environmentId;
const prover = (key: ProofKey) => (request: { method: string; url: string }) => createProof(key, request);
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => (error instanceof RelayError ? error.code : String(error)));

test("a linked environment is listed, online, and its owner's client reads it with an admin's session", async () => {
  const id = await environmentId();
  const listed = (await client().environments("token-alice")).find((environment) => environment.environmentId === id);
  assert.equal(listed?.httpBaseUrl, server.tunnelBaseUrl);
  // Character for character the key the server's descriptor names, which clients compare it with.
  const descriptor = (await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { publicKey: string };
  assert.equal(listed?.environmentPublicKey, descriptor.publicKey);
  assert.equal((await client().status("token-alice", listed!.environmentId)).status, "online");
  assert.ok(tunnels.calls.some((call) => call.endsWith(`-> 127.0.0.1:${server.tunnelPort}`)), "the tunnel points at the server's tunnel-facing loopback listener");

  const key = await createProofKey();
  const granted = await client().connect("token-alice", listed!.environmentId, key.thumbprint);
  const paired = await Effect.runPromise(pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prover(key)));
  // The relay asks for an admin on a person's own link, and the bounds this link was made with allow one.
  assert.deepEqual(paired.scopes, ["history:read", "runners:read", "reviews:configure"]);

  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client: rpc } = yield* openSession(granted.httpBaseUrl, paired.token, prover(key));
        return {
          repos: yield* rpc["history.repos"](),
          // A Connect session can't hand out pairing codes, whatever scopes it asks to pass on.
          delegate: yield* Effect.flip(rpc["access.createPairingCode"]({ scopes: ["history:read"] })),
        };
      }),
    ),
  );
  assert.deepEqual(outcome.repos, ["owner/name", "owner/other"]);
  assert.equal(outcome.delegate._tag === "AuthorizationError" && outcome.delegate.requiredScope, "access:write");
});

test("a credential works once, and only with the key it was minted for", async () => {
  const key = await createProofKey();
  const other = await createProofKey();
  const granted = await client().connect("token-alice", await environmentId(), key.thumbprint);
  const pair = (prove?: ReturnType<typeof prover>) => Effect.runPromise(Effect.flip(pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prove)).pipe(Effect.map((error) => error.reason), Effect.orElseSucceed(() => "paired")));

  assert.equal(await pair(prover(other)), "pairing_rejected", "another key can't redeem it");
  assert.equal(await pair(), "pairing_rejected", "nor can no key at all");
  const paired = await Effect.runPromise(pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prover(key)));
  assert.equal(await pair(prover(key)), "pairing_rejected", "a used credential is spent");

  // The session it bought needs a fresh proof from that key on every use.
  const ticket = (prove?: ReturnType<typeof prover>) => Effect.runPromise(issueTicket(granted.httpBaseUrl, paired.token, prove)).then(() => "ok", () => "refused");
  assert.equal(await ticket(), "refused");
  assert.equal(await ticket(prover(other)), "refused");
  assert.equal(await ticket(prover(key)), "ok");
  const reused = await createProof(key, { method: "POST", url: `${granted.httpBaseUrl}/api/auth/ws-ticket` });
  assert.equal(await ticket(async () => reused), "ok");
  assert.equal(await ticket(async () => reused), "refused", "a proof can't be replayed");
});

test("a user who didn't link the environment gets nothing from the relay", async () => {
  const id = await environmentId();
  const key = await createProofKey();
  assert.equal(await refusal(client().connect("token-bob", id, key.thumbprint)), "environment_link_not_found");
  assert.equal(await refusal(client().status("token-bob", id)), "environment_link_not_found");
  assert.equal(await refusal(client().connect("token-nobody", id, key.thumbprint)), "not_signed_in");
  assert.deepEqual(await client().environments("token-bob"), []);
});

test("the environment refuses relay requests it didn't get from its relay, or got before", async () => {
  const id = await environmentId();
  const key = await createProofKey();
  const mint = (proof: string) => fetch(`${server.tunnelBaseUrl}/api/connect/mint`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ proof }) }).then((response) => response.status);
  const forger = await generateSigningKeyPair();
  const now = Math.floor(Date.now() / 1000);
  const payload = (overrides: Record<string, unknown> = {}) => ({
    iss: "https://relay.example.com",
    aud: environmentAudience(id),
    sub: "user_alice",
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + 120,
    environmentId: id,
    clientProofKeyThumbprint: key.thumbprint,
    cnf: { jkt: key.thumbprint },
    nonce: crypto.randomUUID(),
    scope: ["environment:connect"],
    ...overrides,
  });
  assert.equal(await mint(await signJwt({ privateKey: forger.privateKey, typ: CONNECT_TYP.mintRequest, payload: payload() })), 401, "signed by another key");

  // A genuine relay request, captured on its way to the environment, can't be sent again.
  sentToEnvironment.length = 0;
  await client().connect("token-alice", id, key.thumbprint);
  const captured = JSON.parse(sentToEnvironment.at(-1)!) as { proof: string };
  assert.equal(await mint(captured.proof), 409);
});

test("the machine grants from its own table: this relay's mint for the owner buys review settings, and the same relay naming no role buys a member's reading", async () => {
  const id = await environmentId();
  const key = await createProofKey();
  const granted = await client().connect("token-alice", id, key.thumbprint);
  assert.deepEqual((await Effect.runPromise(pairWithCode(granted.httpBaseUrl, granted.credential, "connect", prover(key)))).scopes, ["history:read", "runners:read", "reviews:configure"]);

  // Signed with this relay's own key, as a relay older than roles asks for the linked person.
  const reader = await createProofKey();
  const now = Math.floor(Date.now() / 1000);
  const proof = await signJwt({
    privateKey: relayConfig.signingPrivateKey,
    typ: CONNECT_TYP.mintRequest,
    payload: { iss: relayConfig.issuer, aud: environmentAudience(id), sub: "user_alice", jti: crypto.randomUUID(), iat: now, exp: now + 120, environmentId: id, clientProofKeyThumbprint: reader.thumbprint, cnf: { jkt: reader.thumbprint }, nonce: crypto.randomUUID(), scope: ["environment:connect"] },
  });
  const minted = (await (await fetch(`${server.tunnelBaseUrl}/api/connect/mint`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ proof }) })).json()) as { credential: string };
  assert.deepEqual((await Effect.runPromise(pairWithCode(server.tunnelBaseUrl, minted.credential, "connect", prover(reader)))).scopes, ["history:read", "runners:read"]);
});

test("the relay rejects an answer that isn't the linked environment's, or that redirects", async () => {
  const id = await environmentId();
  const key = await createProofKey();
  const impostor = await generateSigningKeyPair();
  try {
    // Another process behind the tunnel, signing with a key of its own.
    toEnvironment = async () => {
      const now = Math.floor(Date.now() / 1000);
      const credential = "AAAAA-BBBBB-CCCCC-DDDDD";
      const proof = await signJwt({
        privateKey: impostor.privateKey,
        typ: CONNECT_TYP.mintResponse,
        payload: { iss: environmentAudience(id), aud: "https://relay.example.com", sub: id, jti: crypto.randomUUID(), iat: now, exp: now + 120, environmentId: id, clientProofKeyThumbprint: key.thumbprint, requestNonce: "guess", credential },
      });
      return Response.json({ credential, expiresAt: new Date((now + 120) * 1000).toISOString(), proof });
    };
    assert.equal(await refusal(client().connect("token-alice", id, key.thumbprint)), "environment_response_invalid");
    toEnvironment = async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    assert.equal(await refusal(client().connect("token-alice", id, key.thumbprint)), "environment_redirected");
    assert.equal((await client().status("token-alice", id)).status, "offline");
  } finally {
    toEnvironment = (input, init) => fetch(input, init);
  }
});

test("a link proof is refused when replayed, for another user's challenge, or for a non-loopback origin", async () => {
  const keys = await generateSigningKeyPair();
  const proofFor = async (challengeToken: string, origin = { localHttpHost: "127.0.0.1", localHttpPort: 4517 }) => {
    const { challenge } = await client().linkChallenge(challengeToken);
    const now = Math.floor(Date.now() / 1000);
    const id = "11111111-2222-3333-4444-555555555555";
    return signJwt({
      privateKey: keys.privateKey,
      typ: CONNECT_TYP.linkProof,
      payload: {
        iss: environmentAudience(id),
        aud: "https://relay.example.com",
        sub: id,
        jti: crypto.randomUUID(),
        iat: now,
        exp: now + 120,
        challenge,
        environmentId: id,
        environmentPublicKey: keys.publicKey,
        descriptor: { environmentId: id, label: "example", serverVersion: "0.0.0", protocolVersion: 1 },
        origin,
      },
    });
  };
  const proof = await proofFor("token-alice");
  assert.equal((await client().link("token-alice", proof)).environmentId, "11111111-2222-3333-4444-555555555555");
  assert.equal(await refusal(client().link("token-alice", proof)), "replayed");
  assert.equal(await refusal(client().link("token-alice", await proofFor("token-bob"))), "challenge_invalid");
  assert.equal(await refusal(client().link("token-alice", await proofFor("token-alice", { localHttpHost: "192.168.122.1", localHttpPort: 4517 }))), "origin_not_allowed");
});

test("teardown claims the allocation first, so a stale cleanup never deletes a newer tunnel", async () => {
  const key = { ownerId: "user_alice", environmentId: "11111111-2222-3333-4444-555555555555" };
  const read = await store.allocation(key);
  // A relink while a cleanup is in flight bumps the generation the cleanup read.
  await store.beginAllocation(key, { hostname: read!.hostname, httpBaseUrl: read!.http_base_url, originHost: "127.0.0.1", originPort: 4517 });
  const releasesBefore = tunnels.calls.filter((call) => call.startsWith("release")).length;
  assert.equal(await store.claimForTeardown(read!), false);
  assert.equal(tunnels.calls.filter((call) => call.startsWith("release")).length, releasesBefore);
  assert.equal(await relay.releaseAllocation((await store.allocation(key))!), "released", "a claim on the row as it is now goes through");
  assert.equal(await store.allocation(key), null);
});

test("a saved environment whose first route is down connects through Connect instead", async () => {
  const id = await environmentId();
  const keys = new Map<string, ProofKey>();
  const runtime = createClientRuntime({
    catalog: { list: async () => [], save: async () => {}, remove: async () => {} },
    // What desktop main does with its Clerk sign-in, here with the fake one.
    connect: {
      status: async () => ({ relayUrl: relayHttp.url, signedIn: true }),
      signIn: async () => {},
      signOut: async () => {},
      environments: () => client().linked("token-alice"),
      owners: () => client().owners("token-alice"),
      requestCredential: (environmentId, thumbprint, owner) => client().connect("token-alice", environmentId, thumbprint, owner),
      createProofKey: async () => {
        const key = await createProofKey();
        keys.set(key.thumbprint, key);
        return { keyId: key.thumbprint, thumbprint: key.thumbprint };
      },
      prove: (keyId, request) => createProof(keys.get(keyId)!, request),
    },
  });
  // As the app adds it: from the relay's listing, with the key it pinned at link.
  const listed = (await client().environments("token-alice")).find((environment) => environment.environmentId === id)!;
  await runtime.addConnectRoute(listed, relayHttp.url);
  assert.equal(runtime.store.getState().environments[0]?.serverPublicKey, listed.environmentPublicKey);
  // Put a dead loopback route in front, as if the app had paired on a network it's no longer on.
  const saved = runtime.store.getState().environments[0]!;
  runtime.store.setState({ environments: [{ ...saved, routes: [{ kind: "direct", url: "http://127.0.0.1:9" }, ...saved.routes], token: "rbx_stale" }] });
  runtime.reconnect(id);
  const connected = await new Promise<{ route: string; repos: readonly string[] }>((resolve) => {
    const unsubscribe = runtime.store.subscribe((state) => {
      const connection = state.connections[id];
      if (connection?.status !== "connected") return;
      unsubscribe();
      void runtime.run(id, (rpc) => rpc["history.repos"]()).then((repos) => resolve({ route: connection.route.kind, repos }));
    });
  });
  assert.deepEqual(connected, { route: "connect", repos: ["owner/name", "owner/other"] });
  await runtime.remove(id);
});

test("the sweep is off by default, and a dry run only counts, never reclaiming a host without recovery or an orphan", async () => {
  const id = await environmentId();
  const allocation = (await store.allocation({ ownerId: "user_alice", environmentId: id }))!;
  tunnels.goDown(allocation.tunnel_id!, 10);
  // Cloudflare also lists a tunnel no allocation owns, and one that only just went down.
  tunnels.tunnels.set("orphan", { id: "orphan", name: "rbx-aaaaaaaaaaaaaaaa", status: "down", createdAt: new Date(0).toISOString(), connsInactiveAt: new Date(Date.now() - 60 * 60_000).toISOString() });
  tunnels.tunnels.set("recent", { id: "recent", name: "rbx-bbbbbbbbbbbbbbbb", status: "down", createdAt: new Date(0).toISOString(), connsInactiveAt: new Date(Date.now() - 60_000).toISOString() });
  try {
    assert.equal((await relay.sweep()).listRequests, 0, "off lists nothing");
    relayConfig.cleanupMode = "dry-run";
    const dryRun = await relay.sweep();
    assert.deepEqual([dryRun.candidates, dryRun.wouldDelete, dryRun.skippedNoRecovery, dryRun.skippedOrphan, dryRun.deleted], [2, 0, 1, 1, 0]);
    await Effect.runPromise(server.cloudLink.registerRecovery);
    const registered = await relay.sweep();
    assert.deepEqual([registered.wouldDelete, registered.deleted], [1, 0]);
    assert.ok(tunnels.tunnels.has(allocation.tunnel_id!), "a dry run deletes nothing");
  } finally {
    relayConfig.cleanupMode = "off";
    tunnels.tunnels.delete("orphan");
    tunnels.tunnels.delete("recent");
  }
});

test("a host that registers mid-sweep keeps its tunnel, and a rate limit stops the sweep", async () => {
  const id = await environmentId();
  const tunnelId = (await store.allocation({ ownerId: "user_alice", environmentId: id }))!.tunnel_id!;
  tunnels.goDown(tunnelId, 10);
  relayConfig.cleanupMode = "enabled";
  try {
    // The host comes back between the sweep's listing and its delete.
    tunnels.hooks.beforeGet = async () => {
      tunnels.hooks.beforeGet = undefined;
      await Effect.runPromise(server.cloudLink.registerRecovery);
    };
    const raced = await relay.sweep();
    assert.deepEqual([raced.attempted, raced.deleted, raced.skippedReconnected], [1, 0, 1]);
    assert.ok(tunnels.tunnels.has(tunnelId));
    tunnels.hooks.rateLimitLists = true;
    const limited = await relay.sweep();
    assert.deepEqual([limited.truncated, limited.deleted], [true, 0]);
  } finally {
    tunnels.hooks.rateLimitLists = false;
    relayConfig.cleanupMode = "off";
  }
});

test("an enabled sweep reclaims an idle tunnel, and the host gets a new one under the same hostname", async () => {
  const id = await environmentId();
  const key = { ownerId: "user_alice", environmentId: id };
  const before = (await store.allocation(key))!;
  tunnels.goDown(before.tunnel_id!, 10);
  relayConfig.cleanupMode = "enabled";
  try {
    assert.equal((await relay.sweep()).deleted, 1);
  } finally {
    relayConfig.cleanupMode = "off";
  }
  const reclaimed = (await store.allocation(key))!;
  assert.deepEqual([reclaimed.tunnel_id, reclaimed.dns_record_id, reclaimed.hostname], [null, before.dns_record_id, before.hostname], "only the tunnel goes");
  assert.equal(tunnels.calls.at(-1), `release ${before.tunnel_id}`);
  const key2 = await createProofKey();
  assert.equal(await refusal(client().connect("token-alice", id, key2.thumbprint)), "tunnel_released");
  assert.equal((await client().status("token-alice", id)).status, "offline");

  // What `serve` does when it starts or its connector keeps exiting.
  const state = await Effect.runPromise(ensureTunnel(server.cloudLink));
  const after = (await store.allocation(key))!;
  assert.ok(state?.tunnelId && state.tunnelId !== before.tunnel_id && state.tunnelId === after.tunnel_id);
  assert.equal(state?.connectorToken, `connector-token-for-${after.tunnel_id}`);
  assert.equal(after.hostname, before.hostname);
  assert.ok(tunnels.calls.some((call) => call.startsWith(`provision ${after.tunnel_id}`) && call.endsWith("(dns repointed)")));
  const granted = await client().connect("token-alice", id, key2.thumbprint);
  assert.equal(granted.httpBaseUrl, server.tunnelBaseUrl, "clients keep the same address");
});

test("a linked environment's alert reaches the relay signed with its own key, and goes nowhere without a destination", async () => {
  // This relay has no Slack app, so the alert is accepted and kept in the app.
  assert.equal(await Effect.runPromise(server.cloudLink.notify({ kind: "job_failed", title: "ci / test failed on main" })), false);
  // The same request signed by another key is refused.
  const other = await generateSigningKeyPair();
  const at = Math.floor(Date.now() / 1000);
  const id = await environmentId();
  const forged = await signJwt({ privateKey: other.privateKey, typ: CONNECT_TYP.notify, payload: { iss: environmentAudience(id), aud: relayConfig.issuer, sub: id, jti: crypto.randomUUID(), iat: at, exp: at + 60, environmentId: id, cloudUserId: "user_alice", alert: { kind: "job_failed", title: "forged" } } });
  assert.equal(await refusal(client().notify(forged)), "notify_proof_invalid");
});

test("unlinking with the environment's key removes the link and its tunnel", async () => {
  const id = await environmentId();
  const tunnelId = (await store.allocation({ ownerId: "user_alice", environmentId: id }))!.tunnel_id;
  await Effect.runPromise(server.cloudLink.unlink);
  assert.ok(!(await client().environments("token-alice")).some((environment) => environment.environmentId === id));
  assert.ok(tunnels.calls.at(-1)?.startsWith(`release ${tunnelId} and dns-`), "the tunnel and its DNS record both go");
  const key = await createProofKey();
  assert.equal(await refusal(client().connect("token-alice", id, key.thumbprint)), "environment_link_not_found");
  assert.equal(await Effect.runPromise(server.cloudLink.state), null);
});

test("a pull request webhook reaches a machine that let its relay check its GitHub access, through its own subscription", async () => {
  // A relay with the App's webhook, a stand-in GitHub where the server's user can push to
  // owner/name, and a second server that reviews owner/name and is signed in to GitHub.
  const secret = "webhook-secret";
  const github = fakeGitHub({ installations: [], repositories: { "owner/name": { id: 501, private: true } }, users: { [USER_TOKEN]: { id: 1, installations: [], admin: [], push: ["owner/name"], read: [] } } });
  const forwarding: Promise<DeliveryCounts>[] = [];
  const reviewer = await startTestServer({
    fixtures: false,
    queue: { apiBase: "http://127.0.0.1:9", reportEnvPath: "/nonexistent/report.env", app: TEST_APP, timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } },
    prepare: async (stateDir) => {
      await writeGitHubSession(stateDir);
      await writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/name"] }));
    },
  });
  const githubRelay = createRelay({
    config: relayConfig,
    github: { slug: TEST_APP.slug, webhookSecret: secret, app: undefined },
    background: (task) => void forwarding.push(task),
    store: createStore(sqliteD1(), Date.now),
    identity: fakeIdentity({ "token-carol": "user_carol" }),
    tunnels: fakeTunnels(() => reviewer.tunnelBaseUrl).provider,
    now: Date.now,
    fetch: (input, init) => (new URL(input instanceof Request ? input.url : String(input)).origin === "https://api.github.com" ? github.fetch(input, init) : fetch(input, init)),
  });
  const githubRelayHttp = await serveFetch((request) => githubRelay.fetch(request));
  try {
    await Effect.runPromise(reviewer.cloudLink.link({ relayUrl: githubRelayHttp.url, accessToken: "token-carol", userId: "user_carol", tunnelPort: reviewer.tunnelPort, relayChecksGitHubAccess: true }));
    await reviewer.checkGitHubSubscriptions();
    assert.ok(github.calls.some((call) => call.url === "https://api.github.com/repos/owner/name" && call.authorization === `Bearer ${USER_TOKEN}`), "the relay checked push access with the user's token");

    const heard = Effect.runPromise(reviewer.githubEvents.events.pipe(Stream.take(1), Stream.runCollect));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const body = JSON.stringify({
      action: "opened",
      number: 7,
      installation: { id: 100 },
      repository: { id: 501, full_name: "owner/name", private: true, owner: { login: "owner" } },
      pull_request: { draft: false, user: { login: "octocat" }, head: { sha: "a".repeat(40), repo: { id: 501 } }, base: { ref: "main" } },
    });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))).toString("hex");
    const webhook = await fetch(`${githubRelayHttp.url}/v1/github/events`, { method: "POST", body, headers: { "content-type": "application/json", "x-github-event": "pull_request", "x-github-delivery": crypto.randomUUID(), "x-hub-signature-256": `sha256=${signature}` } });
    assert.deepEqual(await webhook.json(), { outcome: "accepted", environments: 1 });
    assert.deepEqual(await Promise.all(forwarding), [{ environments: 1, forwarded: 1, failed: 0 }]);
    assert.deepEqual(await heard, [{ _tag: "pullRequest", installationId: 100, repository: "owner/name", private: true, action: "opened", number: 7, headSha: "a".repeat(40), baseRef: "main", draft: false, author: "octocat", headIsFork: false }]);
  } finally {
    await githubRelayHttp.close();
    await reviewer.close();
  }
});

