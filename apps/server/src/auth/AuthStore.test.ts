import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ALL_SCOPES, SessionSummary } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as AuthStore from "./AuthStore.ts";
import { normalizeCode, sha256 } from "./secrets.ts";

test("a Connect session expires and is pruned, while a paired app's session lasts until revoked", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const session = (id: string, token: string, extra: object) => ({
      id, tokenHash: sha256(token), label: id, audience: "client", scopes: ["history:read"], createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z", ...extra,
    });
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(
      join(stateDir, ".server", "auth.json"),
      JSON.stringify({ v: 1, codes: [], sessions: [session("old-connect", "rbx_old", { proofKeyThumbprint: "key", expiresAt: "2026-01-01T01:00:00.000Z" }), session("app", "rbx_app", {})] }),
    );
    const layer = AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer));
    const withStore = <A, E>(use: (store: AuthStore.AuthStore["Service"]) => Effect.Effect<A, E>) =>
      Effect.runPromise(Effect.gen(function* () {
        return yield* use(yield* AuthStore.AuthStore);
      }).pipe(Effect.provide(layer)));

    assert.equal(await withStore((store) => store.authenticate("rbx_old", "client", "key")), undefined);
    assert.equal((await withStore((store) => store.authenticate("rbx_app", "client")))?.id, "app");

    // Any write prunes what's expired. A new Connect session gets an expiry of its own.
    const { code } = await withStore((store) => store.createPairingCode(["history:read"], { proofKeyThumbprint: "key-2" }));
    await withStore((store) => store.pair({ code, label: "connect", proofKeyThumbprint: "key-2" }));
    const stored = JSON.parse(await readFile(join(stateDir, ".server", "auth.json"), "utf8")) as { sessions: { id: string; expiresAt?: string; label: string }[] };
    assert.deepEqual(stored.sessions.map((entry) => entry.label), ["app", "connect"]);
    const expiresIn = Date.parse(stored.sessions[1]!.expiresAt!) - Date.now();
    assert.ok(expiresIn > 55 * 60_000 && expiresIn <= 60 * 60_000, `expires in ${expiresIn} ms`);
    assert.equal(stored.sessions[0]!.expiresAt, undefined);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a scope a newer server wrote grants nothing here, and survives this server's rewrites of the file", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const scopes = ["history:read", "future:scope"];
    const authPath = join(stateDir, ".server", "auth.json");
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(
      authPath,
      JSON.stringify({
        v: 1,
        codes: [{ codeHash: sha256(normalizeCode("ABCD-EFGH-JKLM")), scopes, expiresAt: "2999-01-01T00:00:00.000Z" }],
        sessions: [{ id: "newer", tokenHash: sha256("rbx_newer"), label: "newer", audience: "client", scopes, createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: null }],
      }),
    );
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        const found = yield* store.authenticate("rbx_newer", "client");
        const paired = yield* store.pair({ code: "ABCD-EFGH-JKLM", label: "paired here" });
        return { found: found?.scopes, paired: paired.session.scopes, listed: (yield* store.list("")).map((entry) => entry.scopes) };
      }).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    assert.deepEqual(outcome, { found: ["history:read"], paired: ["history:read"], listed: [["history:read"], ["history:read"]] });
    // Pairing rewrote the file; a newer server reading it again finds its scope on both sessions.
    const stored = JSON.parse(await readFile(authPath, "utf8")) as { sessions: { scopes: string[] }[] };
    assert.deepEqual(stored.sessions.map((entry) => entry.scopes), [scopes, scopes]);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a socket that starts watching after its session was revoked still hears of it", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        const { code } = yield* store.createPairingCode(["history:read"]);
        yield* store.pair({ code, label: "example" });
        const [session] = yield* store.list("");
        // The revoke lands between redeeming the ticket and the socket starting to watch.
        yield* store.revoke(session!.id);
        return yield* store.revoked(session!.id).pipe(Effect.as("closed"), Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.succeed("left open") }));
      }).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    assert.equal(outcome, "closed");
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a full session paired before threads, reproduce, changes or review settings gets them; narrow, MCP and Connect sessions don't, and the file stays as it was", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const full = ["history:read", "runners:read", "access:write"];
    const session = (id: string, extra: object) => ({
      id, tokenHash: sha256(`rbx_${id}`), label: id, audience: "client", scopes: full, createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: null, ...extra,
    });
    const sessions = [
      session("full", {}),
      // Paired with every scope after threads came, before reproduce did.
      session("threads", { scopes: [...full, "threads:operate"] }),
      session("narrow", { scopes: ["history:read", "runners:read"] }),
      session("agent", { audience: "mcp" }),
      // Connect never grants access:write; this checks the rule itself refuses a key-bound session.
      session("connect", { proofKeyThumbprint: "key", expiresAt: "2999-01-01T00:00:00.000Z" }),
    ];
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(join(stateDir, ".server", "auth.json"), JSON.stringify({ v: 1, codes: [], sessions }));
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        const scopesOf = (id: string, audience: "client" | "mcp", key?: string) => store.authenticate(`rbx_${id}`, audience, key).pipe(Effect.map((found) => found?.scopes));
        const fullSession = (yield* store.authenticate("rbx_full", "client"))!;
        return {
          full: fullSession.scopes,
          threads: yield* scopesOf("threads", "client"),
          narrow: yield* scopesOf("narrow", "client"),
          agent: yield* scopesOf("agent", "mcp"),
          connect: yield* scopesOf("connect", "client", "key"),
          listed: (yield* store.list("full")).find((entry) => entry.id === "full")?.scopes,
          // It can hand threads on, since it now holds them.
          delegated: (yield* store.delegatePairingCode(fullSession, ["history:read", "threads:operate"])).scopes,
          narrowDelegates: yield* Effect.flip(store.delegatePairingCode((yield* store.authenticate("rbx_narrow", "client"))!, ["threads:operate"])),
          // A Connect credential asks for a key-bound code, which buys at most a Connect admin's scopes.
          bound: (yield* store.createPairingCode(ALL_SCOPES, { proofKeyThumbprint: "key-2" })).scopes,
        };
      }).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    assert.deepEqual(outcome.full, [...full, "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"]);
    assert.deepEqual(outcome.threads, [...full, "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"]);
    assert.deepEqual(outcome.listed, [...full, "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"]);
    assert.deepEqual(outcome.narrow, ["history:read", "runners:read"]);
    assert.deepEqual(outcome.agent, full);
    assert.deepEqual(outcome.connect, full);
    assert.deepEqual(outcome.delegated, ["history:read", "threads:operate"]);
    assert.equal(outcome.narrowDelegates._tag === "AccessError" && outcome.narrowDelegates.reason, "scope_not_held");
    assert.deepEqual(outcome.bound, ["history:read", "runners:read", "reviews:configure"]);
    const stored = JSON.parse(await readFile(join(stateDir, ".server", "auth.json"), "utf8")) as { sessions: { id: string; scopes: string[] }[] };
    assert.deepEqual(stored.sessions.find((entry) => entry.id === "full")?.scopes, full, "an older server reads the same scopes");
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a code paired with a proof key buys a session bound to that key that isn't Connect: full scopes, kept by endConnect, ended after 30 days unused", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const authPath = join(stateDir, ".server", "auth.json");
    const day = 24 * 60 * 60_000;
    const session = (id: string, extra: object) => ({
      id, tokenHash: sha256(`rbx_${id}`), label: id, audience: "client", scopes: ["history:read", "runners:read", "access:write"], createdAt: "2026-01-01T00:00:00.000Z", ...extra,
    });
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(authPath, JSON.stringify({ v: 1, codes: [], sessions: [
      // Last used 29 days ago, so it has a day left, which a use pushes back to 30.
      session("idle", { proofKeyThumbprint: "key-idle", keyFrom: "pairing", lastSeenAt: new Date(Date.now() - 29 * day).toISOString(), expiresAt: new Date(Date.now() + day).toISOString() }),
      session("expired", { proofKeyThumbprint: "key-expired", keyFrom: "pairing", lastSeenAt: null, expiresAt: new Date(Date.now() - 1).toISOString() }),
      // A page's session as a server a release older rewrites it: the marker dropped.
      session("rolled-back", { proofKeyThumbprint: "key-old", lastSeenAt: null, expiresAt: new Date(Date.now() + day).toISOString() }),
    ] }));
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        const { code } = yield* store.createPairingCode(["history:read", "runners:read", "access:write"]);
        const paired = yield* store.pair({ code, label: "browser", proofKeyThumbprint: "key-page", origin: "https://app.example.com" });
        const withoutKey = yield* store.authenticate(paired.token, "client");
        const withKey = yield* store.authenticate(paired.token, "client", "key-page");
        const idle = yield* store.authenticate("rbx_idle", "client", "key-idle");
        const expired = yield* store.authenticate("rbx_expired", "client", "key-expired");
        const ended = yield* store.endConnect();
        return { paired, withoutKey, withKey, idle, expired, ended, listed: yield* store.list("") };
      }).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    assert.deepEqual(outcome.paired.session.scopes, ["history:read", "runners:read", "access:write", "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"]);
    assert.equal(outcome.paired.session.proofKeyThumbprint, "key-page");
    assert.equal(AuthStore.viaConnect(outcome.paired.session), false);
    assert.equal(outcome.withoutKey, undefined, "the token alone gets nothing");
    assert.equal(outcome.withKey?.id, outcome.paired.session.id);
    assert.equal(outcome.idle?.id, "idle");
    assert.equal(outcome.expired, undefined);
    assert.equal(outcome.ended, 1, "only the one read as Connect ends");
    assert.deepEqual(outcome.listed.map((entry) => [entry.label, entry.origin]), [["idle", undefined], ["browser", "https://app.example.com"]]);
    const stored = JSON.parse(await readFile(authPath, "utf8")) as { sessions: { label: string; expiresAt?: string }[] };
    const expiresIn = (label: string) => Date.parse(stored.sessions.find((entry) => entry.label === label)!.expiresAt!) - Date.now();
    for (const label of ["idle", "browser"]) assert.ok(expiresIn(label) > 30 * day - 60_000 && expiresIn(label) <= 30 * day, `${label} expires in ${expiresIn(label)} ms`);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a keyFrom a later release writes is kept as written and read as Connect, and every other session still works", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const authPath = join(stateDir, ".server", "auth.json");
    const session = (id: string, extra: object) => ({
      id, tokenHash: sha256(`rbx_${id}`), label: id, audience: "client", scopes: ["history:read", "runners:read", "access:write"], createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: null, ...extra,
    });
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(authPath, JSON.stringify({ v: 1, codes: [], sessions: [session("app", {}), session("future", { proofKeyThumbprint: "key-future", keyFrom: "future", expiresAt: "2999-01-01T00:00:00.000Z" })] }));
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        const app = yield* store.authenticate("rbx_app", "client");
        const future = yield* store.authenticate("rbx_future", "client", "key-future");
        const kept = JSON.parse(yield* Effect.promise(() => readFile(authPath, "utf8"))) as { sessions: { id: string; keyFrom?: string }[] };
        return { app: app?.id, future, kept: kept.sessions.find((entry) => entry.id === "future")?.keyFrom, ended: yield* store.endConnect() };
      }).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    assert.equal(outcome.app, "app");
    assert.equal(outcome.future !== undefined && AuthStore.viaConnect(outcome.future), true);
    assert.deepEqual(outcome.future?.scopes, ["history:read", "runners:read", "access:write"], "nothing widened");
    assert.equal(outcome.kept, "future", "the writes that recorded each use kept it");
    assert.equal(outcome.ended, 1, "the link watch ends it as Connect");
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a web page's session with a socket open is kept from expiring, at most once a day; one without a socket isn't", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const authPath = join(stateDir, ".server", "auth.json");
    const day = 24 * 60 * 60_000;
    const inDays = (days: number) => new Date(Date.now() + days * day).toISOString();
    const session = (id: string, expiresAt: string) => ({
      id, tokenHash: sha256(`rbx_${id}`), label: id, audience: "client", scopes: ["history:read"], createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: null, proofKeyThumbprint: `key-${id}`, keyFrom: "pairing", expiresAt,
    });
    const sessions = [session("open", inDays(2)), session("closed", inDays(2)), session("pushed-today", inDays(29.5))];
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(authPath, JSON.stringify({ v: 1, codes: [], sessions }));
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* AuthStore.AuthStore;
          // Sockets for two of them, as the RPC socket watches its session; one closes again.
          yield* Effect.forkScoped(store.revoked("open"));
          yield* Effect.forkScoped(store.revoked("pushed-today"));
          const closing = yield* Effect.forkScoped(store.revoked("closed"));
          yield* Effect.sleep("20 millis");
          yield* Fiber.interrupt(closing);
          yield* store.keepOpenSessions;
        }),
      ).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    const stored = JSON.parse(await readFile(authPath, "utf8")) as { sessions: { id: string; expiresAt: string }[] };
    const expiresAt = (id: string) => stored.sessions.find((entry) => entry.id === id)?.expiresAt;
    assert.ok(Date.parse(expiresAt("open")!) > Date.now() + 30 * day - 60_000);
    assert.equal(expiresAt("closed"), sessions[1]!.expiresAt);
    assert.equal(expiresAt("pushed-today"), sessions[2]!.expiresAt);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a stored origin longer than any real one lists as unknown, so the access list still encodes, and stays in the file as written", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const authPath = join(stateDir, ".server", "auth.json");
    const origin = `https://${"a".repeat(300)}.example.com`;
    const stored = { id: "long", tokenHash: sha256("rbx_long"), label: "browser", audience: "client", scopes: ["history:read"], createdAt: "2026-01-01T00:00:00.000Z", lastSeenAt: null, origin };
    await mkdir(join(stateDir, ".server"), { recursive: true });
    await writeFile(authPath, JSON.stringify({ v: 1, codes: [], sessions: [stored] }));
    const listed = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        yield* store.authenticate("rbx_long", "client");
        return yield* store.list("");
      }).pipe(Effect.provide(AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer)))),
    );
    assert.deepEqual(listed.map((entry) => entry.origin), ["unknown"]);
    assert.doesNotThrow(() => Schema.encodeUnknownSync(Schema.Array(SessionSummary))(listed));
    const kept = JSON.parse(await readFile(authPath, "utf8")) as { sessions: { origin?: string }[] };
    assert.equal(kept.sessions[0]?.origin, origin);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("a code waits until it's used, thrown away or out of time, and one thrown away pairs nothing", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-auth-"));
  try {
    const layer = AuthStore.layer.pipe(Layer.provideMerge(ServerPaths.layer(stateDir)), Layer.provideMerge(NodeServices.layer));
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* AuthStore.AuthStore;
        const used = yield* store.createPairingCode(["history:read"]);
        assert.equal(yield* store.pairingCodeWaiting(used.code), true);
        yield* store.pair({ code: used.code, label: "test" });
        assert.equal(yield* store.pairingCodeWaiting(used.code), false);
        const thrown = yield* store.createPairingCode(["history:read"]);
        yield* store.cancelPairingCode(thrown.code);
        assert.equal(yield* store.pairingCodeWaiting(thrown.code), false);
        assert.equal((yield* Effect.exit(store.pair({ code: thrown.code, label: "test" })))._tag, "Failure");
        const brief = yield* store.createPairingCode(["history:read"], { ttlMs: 1 });
        yield* Effect.sleep("20 millis");
        assert.equal(yield* store.pairingCodeWaiting(brief.code), false);
      }).pipe(Effect.provide(layer)),
    );
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
