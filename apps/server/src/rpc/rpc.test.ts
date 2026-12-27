import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createClientRuntime, issueTicket, openSession, pairWithCode, type SavedEnvironment } from "@runnerbox/client-runtime";
import { type AuthScope, DEFAULT_REVIEW_LIMITS, DEFAULT_REVIEW_RULES, MCP_SCOPES, RPC_SCOPES } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { createJobLog } from "runnerbox/src/tracking/job-log.ts";
import { summarizeJobs } from "runnerbox/src/tracking/report.ts";
import { startTestServer } from "../testing/testServer.ts";

let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  server = await startTestServer();
});
after(() => server.close());

const pairAs = async (scopes: ReadonlyArray<AuthScope>, label = "test") => {
  const { code } = await server.createPairingCode(scopes);
  return Effect.runPromise(pairWithCode(server.baseUrl, code, label));
};

// Runs `use` with an RPC client for `token`, so each test opens and closes its own socket.
const withClient = <A, E>(token: string, use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));

test("job summaries over the socket match what the core computes from the same log", async () => {
  const { token } = await pairAs(["history:read"]);
  const remote = await withClient(token, (client) => client["history.jobSummaries"]({ repo: "owner/name", days: 7, by: "labels" }));
  const since = Date.now() - 7 * 24 * 60 * 60_000;
  const records = (await createJobLog(join(server.stateDir, "owner__name.ndjson")).read()).filter(
    (record) => Date.parse(record.createdAt) >= since,
  );
  const local = summarizeJobs(records);
  assert.deepEqual(
    remote.map(({ job, runnerType, ran, failed, p50Ms }) => ({ job, runnerType, ran, failed, p50Ms })),
    local.map(({ job, runnerType, ran, failed, p50Ms }) => ({ job, runnerType, ran, failed, p50Ms })),
  );
  assert.ok(remote.some((row) => row.vmLowP50MiB !== null), "self-hosted rows join the install's samples");
});

test("each call is checked against the session's scopes", async () => {
  const { token } = await pairAs(["runners:read"]);
  const result = await withClient(token, (client) =>
    Effect.all({
      events: client["runners.events"]({ days: 7 }),
      runs: Effect.flip(client["history.runs"]({ repo: "owner/name", days: 7, limit: 10 })),
      // The inbox reads history, so runner access alone isn't enough.
      inbox: Effect.flip(client["inbox.list"]({ days: 7 })),
      sessions: Effect.flip(client["access.sessions"]()),
    }),
  );
  assert.ok(result.events.length > 0);
  assert.equal(result.runs._tag, "AuthorizationError");
  assert.equal(result.inbox._tag === "AuthorizationError" && result.inbox.requiredScope, "history:read");
  assert.equal(result.sessions._tag === "AuthorizationError" && result.sessions.requiredScope, "access:write");
});

test("only a session with access:write reads or changes whether the relay may check GitHub access, and it's off until set", async () => {
  // What a Connect session holds, which must never let the relay turn this on for itself.
  const connect = await pairAs(["history:read", "runners:read"]);
  const refused = await withClient(connect.token, (client) => Effect.all([Effect.flip(client["connect.githubAccess"]()), Effect.flip(client["connect.setGitHubAccess"]({ allowed: true }))]));
  assert.deepEqual(refused.map((error) => error._tag === "AuthorizationError" && error.requiredScope), ["access:write", "access:write"]);

  const { token } = await pairAs(["access:write"]);
  const unlinked = await withClient(token, (client) => Effect.flip(client["connect.setGitHubAccess"]({ allowed: true })));
  assert.equal(unlinked._tag === "RelayGitHubAccessError" && unlinked.reason, "not_linked");

  const link = join(server.stateDir, ".server", "connect.json");
  const relayUrl = "https://relay.example.com";
  await writeFile(link, JSON.stringify({ relayUrl, relayIssuer: relayUrl, relayPublicKey: "not-a-key", cloudUserId: "user_example", httpBaseUrl: "https://example.connect.example.com", connectorToken: "not-a-real-connector-token", tunnelPort: 1, linkedAt: new Date().toISOString() }), { mode: 0o600 });
  try {
    const seen = await withClient(token, (client) =>
      Effect.all([client["connect.githubAccess"](), client["connect.setGitHubAccess"]({ allowed: true }), client["connect.setGitHubAccess"]({ allowed: false })]),
    );
    assert.deepEqual(seen, [{ relayUrl, allowed: false }, { relayUrl, allowed: true }, { relayUrl, allowed: false }]);
  } finally {
    await rm(link, { force: true });
  }
});

// The five review settings `reviews:configure` reaches, and the count of recent pull requests read
// to pick repositories. Anything else put under it fails the table below.
const CONFIGURE_METHODS = ["reviews.setRepo", "reviews.setPost", "reviews.setRules", "reviews.remember", "reviews.forget", "reviews.reword", "reviews.recentPulls", "reviews.setLinks"];

test("a session holding reviews:configure and the read scopes may call the review settings, memory and links, the recent pull requests and the read methods, nothing else", () => {
  const allowedWith = (scopes: ReadonlyArray<AuthScope>) => Object.entries(RPC_SCOPES).filter(([, needs]) => needs.every((scope) => scopes.includes(scope))).map(([method]) => method);
  const allowed = allowedWith(["history:read", "runners:read", "reviews:configure"]);
  assert.deepEqual(allowed.toSorted(), [...allowedWith(MCP_SCOPES), ...CONFIGURE_METHODS].toSorted());
  // Whether the relay may check GitHub access, and the bounds on what it grants, stay with
  // access:write, out of a Connect admin's reach.
  for (const method of ["connect.githubAccess", "connect.setGitHubAccess", "connect.policy", "connect.setPolicy"]) assert.ok(method in RPC_SCOPES && !allowed.includes(method), method);
});

test("reviews:configure gets past the server's scope check for those, and a full session paired before it keeps them", async () => {
  // Each call's outcome by tag: a refusal is an AuthorizationError, anything else got past the scope check.
  const outcome = <A, E extends { readonly _tag: string }, R>(call: Effect.Effect<A, E, R>) => call.pipe(Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "ok" }));
  const configure = (token: string) =>
    withClient(token, (client) =>
      Effect.all({
        "reviews.setRepo": outcome(client["reviews.setRepo"]({ repo: "owner/name", review: false })),
        "reviews.setPost": outcome(client["reviews.setPost"]({ repo: "owner/name", post: false })),
        "reviews.setRules": outcome(client["reviews.setRules"]({ rules: DEFAULT_REVIEW_RULES })),
        "reviews.remember": outcome(client["reviews.remember"]({ repo: "owner/name", text: "Generated files are fine." })),
        "reviews.forget": outcome(client["reviews.forget"]({ repo: "owner/name", id: "none" })),
        "reviews.reword": outcome(client["reviews.reword"]({ repo: "owner/name", id: "none", text: "Generated files are fine." })),
        "reviews.recentPulls": outcome(client["reviews.recentPulls"]()),
        "reviews.setLinks": outcome(client["reviews.setLinks"]({ repo: "owner/name", links: [] })),
        "reviews.setLimits": outcome(client["reviews.setLimits"]({ limits: DEFAULT_REVIEW_LIMITS })),
      }),
    );
  const refused = (outcomes: Record<string, string>) => Object.entries(outcomes).filter(([, tag]) => tag === "AuthorizationError").map(([method]) => method);

  const admin = await pairAs(["history:read", "reviews:configure"]);
  assert.deepEqual(refused(await configure(admin.token)), ["reviews.setLimits"]);
  // Stored as an older server paired it; the scope comes from the widening, not the file.
  const full = await pairAs(["history:read", "runners:read", "access:write"]);
  assert.deepEqual(refused(await configure(full.token)), []);
  const reader = await pairAs(["history:read", "runners:read"]);
  assert.deepEqual(refused(await configure(reader.token)), [...CONFIGURE_METHODS, "reviews.setLimits"]);
});

test("a session can only delegate scopes it holds, and a revoked session can't open a socket", async () => {
  const admin = await pairAs(["history:read", "access:write"]);
  const reader = await pairAs(["history:read"], "to revoke");
  const outcome = await withClient(admin.token, (client) =>
    Effect.gen(function* () {
      const widened = yield* Effect.flip(client["access.createPairingCode"]({ scopes: ["runners:read"] }));
      const narrowed = yield* client["access.createPairingCode"]({ scopes: ["history:read"] });
      const sessions = yield* client["access.sessions"]();
      const victim = sessions.find((session) => session.label === "to revoke");
      yield* client["access.revokeSession"]({ id: victim!.id });
      return { widened, narrowed, listed: sessions.some((session) => "token" in session || "tokenHash" in session) };
    }),
  );
  assert.equal(outcome.widened._tag === "AccessError" && outcome.widened.reason, "scope_not_held");
  assert.deepEqual(outcome.narrowed.scopes, ["history:read"]);
  assert.equal(outcome.listed, false, "the access list never carries a credential");
  const refused = await Effect.runPromise(Effect.flip(issueTicket(server.baseUrl, reader.token)));
  assert.equal(refused.reason, "unauthorized");
});

test("a pairing code works once, and a WebSocket ticket opens one socket", async () => {
  const { code } = await server.createPairingCode(["history:read"]);
  const first = await Effect.runPromise(pairWithCode(server.baseUrl, code.toLowerCase(), "test"));
  assert.deepEqual(first.scopes, ["history:read"]);
  const second = await Effect.runPromise(Effect.flip(pairWithCode(server.baseUrl, code, "test")));
  assert.equal(second.reason, "pairing_rejected");

  const { ticket } = await Effect.runPromise(issueTicket(server.baseUrl, first.token));
  const url = `${server.baseUrl.replace("http", "ws")}/ws?ticket=${ticket}`;
  const opens = async () =>
    new Promise<boolean>((resolve) => {
      const socket = new WebSocket(url);
      socket.onopen = () => {
        socket.close();
        resolve(true);
      };
      socket.onerror = () => resolve(false);
    });
  assert.equal(await opens(), true);
  assert.equal(await opens(), false);
});

test("runner state streams from the file up keeps, and an install that stopped updating it is stale", async () => {
  const { token } = await pairAs(["runners:read"]);
  const quiet = join(server.stateDir, "quiet");
  await mkdir(quiet);
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  await writeFile(
    join(quiet, "state.json"),
    JSON.stringify({ v: 1, install: "quiet", pid: 1, startedAt: old, updatedAt: old, stopping: false, kinds: [] }),
  );
  const [first] = await withClient(token, (client) => Stream.runCollect(Stream.take(client["runners.subscribeState"](), 1)));
  const byInstall = Object.fromEntries((first ?? []).map((install) => [install.install, install]));
  assert.equal(byInstall.example?.stale, false);
  assert.deepEqual(
    byInstall.example?.kinds.flatMap((kind) => kind.slots.map((slot) => `${kind.name} ${slot.slot} ${slot.phase}`)),
    ["linux 1 busy", "linux 2 waiting", "docker 1 backoff"],
  );
  assert.equal(byInstall.quiet?.stale, true);
});

test("revoking a session closes its open socket, and a revoked session can't delegate a pairing code", async () => {
  const admin = await pairAs(["history:read", "access:write"], "admin");
  const other = await pairAs(["history:read", "access:write"], "revoked admin");
  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, closed } = yield* openSession(server.baseUrl, other.token);
        assert.ok((yield* client["history.repos"]()).length > 0, "the socket works before the revoke");
        const sessions = yield* Effect.scoped(Effect.flatMap(openSession(server.baseUrl, admin.token), ({ client: adminClient }) => adminClient["access.sessions"]()));
        const victim = sessions.find((session) => session.label === "revoked admin")!;
        yield* Effect.scoped(Effect.flatMap(openSession(server.baseUrl, admin.token), ({ client: adminClient }) => adminClient["access.revokeSession"]({ id: victim.id })));
        const closedInTime = yield* closed.pipe(Effect.as(true), Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }));
        return { victim, closedInTime };
      }),
    ),
  );
  assert.equal(outcome.closedInTime, true, "the revoked session's socket closed");
  const delegated = await Effect.runPromise(
    Effect.flip(server.auth.delegatePairingCode({ id: outcome.victim.id, label: "revoked admin", audience: "client", scopes: ["history:read", "access:write"] }, ["history:read"])),
  );
  assert.equal(delegated._tag === "AccessError" && delegated.reason, "unknown_session");
});

test("pairing pins the server's key, and an environment saved before pinning pins it on its first authenticated connect", async () => {
  const saves: SavedEnvironment[] = [];
  const runtime = createClientRuntime({ catalog: { list: async () => [], save: async (environment) => void saves.push(environment), remove: async () => {} } });
  await runtime.load();
  const { code } = await server.createPairingCode(["history:read"]);
  const paired = await runtime.pairDirect(server.baseUrl, code, "pinned");
  const descriptor = (await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { publicKey: string };
  assert.equal(paired.serverPublicKey, descriptor.publicKey);
  await runtime.remove(paired.environmentId);

  // The same session, saved as a client from before pinning would have it.
  const { serverPublicKey: _, ...legacy } = paired;
  const upgraded = createClientRuntime({ catalog: { list: async () => [legacy], save: async (environment) => void saves.push(environment), remove: async () => {} } });
  await upgraded.load();
  // The key is pinned before the session counts as connected.
  await new Promise<void>((resolve) => {
    const unsubscribe = upgraded.store.subscribe((state) => {
      if (state.connections[legacy.environmentId]?.status !== "connected") return;
      unsubscribe();
      resolve();
    });
  });
  assert.equal(upgraded.store.getState().environments[0]?.serverPublicKey, descriptor.publicKey);
  assert.equal(saves.at(-1)?.serverPublicKey, descriptor.publicKey);
  await upgraded.remove(legacy.environmentId);
});
