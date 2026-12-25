import { join } from "node:path";
import {
  AccessError,
  type AuthScope,
  CONNECT_ROLE_SCOPES,
  heldScopes,
  knownScopes,
  MCP_SCOPES,
  ORIGIN_MAX_LENGTH,
  type PairingCode,
  ScopeName,
  SessionAudience,
  type SessionSummary,
} from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { newId, newPairingCode, newToken, normalizeCode, sha256 } from "./secrets.ts";

export class AuthStoreError extends Schema.TaggedError<AuthStoreError>()("AuthStoreError", {
  operation: Schema.Literals(["read", "write"]),
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Couldn't ${this.operation} the server's auth file.`;
  }
}

export class PairingRejected extends Schema.TaggedError<PairingRejected>()("PairingRejected", {}) {
  override get message() {
    return "That pairing code is wrong, used or expired.";
  }
}

// Kept as written, so a scope this build doesn't know survives its rewrites of the file for a newer
// server to read again; `knownScopes` decides what it grants here.
const StoredScopes = Schema.Array(ScopeName);

// What a Connect credential was minted for: the link's owner, the member who asked, the role the
// machine granted, and when, as the mint request's `iat` on the relay's clock, which a revoke's
// `changedAt` is compared with. The role is kept as written, like scopes; the scopes are what grant.
// `linkedAt` names the link it came through, so one from an earlier link is told apart even when
// the owner is the same; a grant from before it had none.
const ConnectGrant = Schema.Struct({ ownerId: Schema.String, memberId: Schema.String, role: Schema.String.check(Schema.isMaxLength(32)), grantedAt: Schema.Int, linkedAt: Schema.optionalKey(Schema.String) });
export type ConnectGrant = typeof ConnectGrant.Type;
// A key-bound session or credential, as `endConnect` asks whether to keep it: its scopes as stored.
export type KeyBound = { readonly scopes: ReadonlyArray<string>; readonly connect?: ConnectGrant };

// Only hashes are stored, so reading this file gives nobody a working code or token.
const StoredSession = Schema.Struct({
  id: Schema.String,
  tokenHash: Schema.String,
  label: Schema.String,
  audience: SessionAudience,
  scopes: StoredScopes,
  createdAt: Schema.String,
  lastSeenAt: Schema.NullOr(Schema.String),
  // Every use must carry a DPoP proof from the key with this thumbprint. Set for a session bought
  // with a Connect credential, and for one a web page paired with a code.
  proofKeyThumbprint: Schema.optionalKey(Schema.String),
  // `pairing` for a key-bound session paired with a code, which is no Connect session. A server a
  // release older drops it on its next write and reads the session as Connect, which its link
  // watch then ends within seconds: a rollback ends these sessions, never widens them. Any other
  // value, from a later release, is kept as written and read as Connect here, the narrow side.
  keyFrom: Schema.optionalKey(Schema.String),
  // The web page that paired it, as its Origin named it, for the access list.
  origin: Schema.optionalKey(Schema.String),
  // Key-bound sessions and a thread turn's MCP token expire; others last until revoked.
  expiresAt: Schema.optionalKey(Schema.String),
  // A server a release older drops this when it rewrites the file, so such a session can't be
  // revoked by member; it still expires within the hour.
  connect: Schema.optionalKey(ConnectGrant),
});
const StoredCode = Schema.Struct({
  codeHash: Schema.String,
  scopes: StoredScopes,
  expiresAt: Schema.String,
  proofKeyThumbprint: Schema.optionalKey(Schema.String),
  connect: Schema.optionalKey(ConnectGrant),
});
const AuthFile = Schema.Struct({
  v: Schema.Literal(1),
  codes: Schema.Array(StoredCode),
  sessions: Schema.Array(StoredSession),
  // One-time IDs already used (relay proofs, DPoP proofs), until they'd have expired anyway.
  used: Schema.optionalKey(Schema.Array(Schema.Struct({ key: Schema.String, expiresAt: Schema.Number }))),
});
type AuthFile = typeof AuthFile.Type;
const decodeAuthFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AuthFile));

// Which listener a request came in on. `tunnel` is the one only `cloudflared` points at, which
// accepts key-bound Connect credentials and sessions and nothing else.
export type Entry = "local" | "tunnel";

export type Session = Pick<typeof StoredSession.Type, "id" | "label" | "audience" | "proofKeyThumbprint" | "keyFrom" | "connect"> & { readonly scopes: ReadonlyArray<AuthScope> };

// Bought with a Connect credential, so it came through the relay: bound to a key, and not by a
// pairing code.
export const viaConnect = (session: Pick<Session, "proofKeyThumbprint" | "keyFrom">) => session.proofKeyThumbprint !== undefined && session.keyFrom !== "pairing";

// A credential bound to a proof key never buys more than a Connect admin's scopes, whoever asked.
const PROOF_BOUND_SCOPES: ReadonlyArray<AuthScope> = CONNECT_ROLE_SCOPES.admin;

const CODE_TTL_MS = 15 * 60_000;
const TICKET_TTL_MS = 30_000;
// Recording every request would rewrite the file on each call, so last-seen is coarse.
const SEEN_RESOLUTION_MS = 60_000;
// A Connect session lasts long enough to open its socket and reconnect for a while. Each new
// connection mints another, so a failing reconnect loop can't pile up sessions that last forever.
const KEY_BOUND_SESSION_TTL_MS = 60 * 60_000;
// A web page's session ends after 30 days unused, each use pushing that back: a socket ticket, or
// a day with a socket open. The desktop app's sessions last until revoked.
const PAGE_SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;
const OPEN_SOCKET_REFRESH_MS = 24 * 60 * 60_000;
const unexpired = (now: number) => (session: { expiresAt?: string }) => session.expiresAt === undefined || Date.parse(session.expiresAt) > now;

// Pairing codes, sessions and WebSocket tickets. The file is shared with `pair` and `mcp-token`
// run as separate processes, so it's read again on every check rather than cached.
export class AuthStore extends Context.Service<
  AuthStore,
  {
    // `connect` is kept on a key-bound code and the session it buys.
    readonly createPairingCode: (
      scopes: ReadonlyArray<AuthScope>,
      options?: { readonly proofKeyThumbprint?: string; readonly ttlMs?: number; readonly connect?: ConnectGrant },
    ) => Effect.Effect<PairingCode, AuthStoreError>;
    // A session can hand on only scopes it holds itself.
    readonly delegatePairingCode: (
      session: Session,
      scopes: ReadonlyArray<AuthScope>,
    ) => Effect.Effect<PairingCode, AuthStoreError | AccessError>;
    // `proofKeyThumbprint` is the key that signed the request's DPoP proof, if it had one. A code
    // bound to no key binds the session to that one, if given; `origin` is the page that asked.
    readonly pair: (input: {
      readonly code: string;
      readonly label: string;
      readonly proofKeyThumbprint?: string | undefined;
      readonly origin?: string | undefined;
      // Refuses a code that isn't bound to a key, leaving it unspent for its owner.
      readonly keyBoundOnly?: boolean;
    }) => Effect.Effect<{ readonly token: string; readonly session: Session }, AuthStoreError | PairingRejected>;
    // Whoever holds a code may throw it away unspent, as a page already paired does with the link
    // that brought it there; knowing the code, it could as well have paired.
    readonly cancelPairingCode: (code: string) => Effect.Effect<void, AuthStoreError>;
    // Whether a code still waits to be used: not spent, thrown away or expired.
    readonly pairingCodeWaiting: (code: string) => Effect.Effect<boolean, AuthStoreError>;
    // `ttlMs` makes the token expire on its own, for one that should be revoked but might not be.
    readonly mintMcpToken: (label: string, options?: { readonly ttlMs?: number }) => Effect.Effect<{ readonly token: string; readonly session: Session }, AuthStoreError>;
    readonly authenticate: (
      token: string,
      audience: SessionAudience,
      proofKeyThumbprint?: string | undefined,
    ) => Effect.Effect<Session | undefined, AuthStoreError>;
    // True the first time `key` is seen before `expiresAt`, false on a replay.
    readonly consumeOnce: (key: string, expiresAt: number) => Effect.Effect<boolean, AuthStoreError>;
    // A ticket opens a socket only on the listener it was issued on.
    readonly issueTicket: (session: Session, entry: Entry) => Effect.Effect<{ readonly ticket: string; readonly expiresAt: string }>;
    readonly redeemTicket: (ticket: string, entry: Entry) => Effect.Effect<Session | undefined, AuthStoreError>;
    readonly list: (currentId: string) => Effect.Effect<ReadonlyArray<SessionSummary>, AuthStoreError>;
    readonly revoke: (id: string) => Effect.Effect<void, AuthStoreError | AccessError>;
    // Ends what `memberId` holds through the link of `ownerId` that was granted at or before
    // `changedAt` (seconds): sessions, whose sockets close, and credentials not yet redeemed. A grant
    // made after it, at the role the change left, stays. Returns how many sessions ended.
    readonly revokeMember: (input: { readonly ownerId: string; readonly memberId: string; readonly changedAt: number }) => Effect.Effect<number, AuthStoreError>;
    // Ends Connect sessions and unredeemed credentials, and closes their sockets: for a link made
    // or removed, or bounds that now grant less. `keeps` says which may stay; without it none do. Sockets this server holds for sessions no
    // longer in the file close too, since another process, such as `link`, may have removed them.
    readonly endConnect: (keeps?: (held: KeyBound) => boolean) => Effect.Effect<number, AuthStoreError>;
    // Completes when this server revokes the session, so whatever it opened can be closed.
    readonly revoked: (sessionId: string) => Effect.Effect<void>;
    // Pushes back the idle expiry of each web page's session with a socket open on this server, at
    // most once a day each, since an open socket is use. The link watch runs it on every look.
    readonly keepOpenSessions: Effect.Effect<void, AuthStoreError>;
  }
>()("runnerbox/server/AuthStore") {}

// A client session paired by address or SSH with `access:write` was given everything the server
// offered, so it also gets scopes added since: `threads:operate`, `threads:reproduce`,
// `changes:approve` and `reviews:configure`. The owner chose this widening, on the rule that a paired
// device gets what the server learns; `changes:approve` is the first that lets a device change how
// runners run, and `reviews:configure` only splits off review settings `access:write` already
// covered. Stored scopes never change, so an older server reads the file as before; MCP tokens and
// Connect sessions get nothing extra. The list is WIDENED_BY_ACCESS_WRITE, shared with the Access
// page so a pairing code shows what it will really grant.
const effectiveScopes = (stored: typeof StoredSession.Type): ReadonlyArray<AuthScope> =>
  stored.audience === "client" ? heldScopes(stored.scopes, viaConnect(stored)) : knownScopes(stored.scopes);

const toSession = (stored: typeof StoredSession.Type): Session => ({
  id: stored.id,
  label: stored.label,
  audience: stored.audience,
  scopes: effectiveScopes(stored),
  ...(stored.proofKeyThumbprint === undefined ? {} : { proofKeyThumbprint: stored.proofKeyThumbprint }),
  ...(stored.keyFrom === undefined ? {} : { keyFrom: stored.keyFrom }),
  ...(stored.connect === undefined ? {} : { connect: stored.connect }),
});

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const path = join(serverDir, "auth.json");
  const lock = yield* Semaphore.make(1);
  // Tickets are short and single-use, and die with the process, so they never touch disk.
  const tickets = new Map<string, { sessionId: string; expiresAt: number; entry: Entry }>();
  // Sockets waiting to hear their session was revoked, by session ID.
  const watchers = new Map<string, Set<Deferred.Deferred<void>>>();

  const read = fs.readFileString(path).pipe(
    Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound" ? Effect.succeed("") : Effect.fail(error),
    ),
    Effect.flatMap((text): Effect.Effect<AuthFile, unknown> =>
      text === "" ? Effect.succeed({ v: 1, codes: [], sessions: [] }) : decodeAuthFile(text),
    ),
    Effect.mapError((cause) => new AuthStoreError({ operation: "read", cause })),
  );

  // The file as of now, without sessions that have expired but not yet been pruned.
  const readLive = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const file = yield* read;
    return { ...file, sessions: file.sessions.filter(unexpired(now)) };
  });

  const write = (file: AuthFile) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify(file, null, 2)}\n`)),
      Effect.mapError((cause) => new AuthStoreError({ operation: "write", cause })),
    );

  // Read, change and write under one lock, dropping expired codes on the way.
  const update = <A, E>(change: (file: AuthFile, now: number) => Effect.Effect<readonly [AuthFile, A], E>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* read;
        const live = {
          ...current,
          codes: current.codes.filter((code) => Date.parse(code.expiresAt) > now),
          used: (current.used ?? []).filter((entry) => entry.expiresAt > now),
          sessions: current.sessions.filter(unexpired(now)),
        };
        const [next, result] = yield* change(live, now);
        yield* write(next);
        return result;
      }),
    );

  const addSession = (file: AuthFile, now: number, fields: Omit<typeof StoredSession.Type, "id" | "tokenHash" | "createdAt" | "lastSeenAt">) => {
    const token = newToken();
    const stored = { ...fields, id: newId(), tokenHash: sha256(token), createdAt: new Date(now).toISOString(), lastSeenAt: null };
    return [{ ...file, sessions: [...file.sessions, stored] }, { token, session: toSession(stored) }] as const;
  };

  const createPairingCode = Effect.fn("AuthStore.createPairingCode")(function* (
    scopes: ReadonlyArray<AuthScope>,
    options: { readonly proofKeyThumbprint?: string; readonly ttlMs?: number; readonly connect?: ConnectGrant } = {},
  ) {
    const code = newPairingCode();
    return yield* update((file, now) => {
      const expiresAt = new Date(now + (options.ttlMs ?? CODE_TTL_MS)).toISOString();
      const bound = options.proofKeyThumbprint;
      const stored = {
        codeHash: sha256(normalizeCode(code)),
        scopes: [...new Set(scopes)].filter((scope) => bound === undefined || PROOF_BOUND_SCOPES.includes(scope)),
        expiresAt,
        ...(bound === undefined ? {} : { proofKeyThumbprint: bound, ...(options.connect === undefined ? {} : { connect: options.connect }) }),
      };
      return Effect.succeed([{ ...file, codes: [...file.codes, stored] }, { code, scopes: stored.scopes, expiresAt }] as const);
    });
  });

  const cancelPairingCode = (code: string) => {
    const codeHash = sha256(normalizeCode(code));
    return update((file) => Effect.succeed([{ ...file, codes: file.codes.filter((stored) => stored.codeHash !== codeHash) }, undefined] as const));
  };

  const pairingCodeWaiting = (code: string) => {
    const codeHash = sha256(normalizeCode(code));
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const file = yield* readLive;
      return file.codes.some((stored) => stored.codeHash === codeHash && Date.parse(stored.expiresAt) > now);
    });
  };

  const delegatePairingCode = Effect.fn("AuthStore.delegatePairingCode")(function* (
    session: Session,
    scopes: ReadonlyArray<AuthScope>,
  ) {
    if (!scopes.every((scope) => session.scopes.includes(scope))) return yield* new AccessError({ reason: "scope_not_held" });
    // A socket keeps the session it opened with, so check it hasn't been revoked since.
    if (!(yield* readLive).sessions.some((stored) => stored.id === session.id)) return yield* new AccessError({ reason: "unknown_session" });
    return yield* createPairingCode(scopes);
  });

  const pair = Effect.fn("AuthStore.pair")(function* (input: {
    readonly code: string;
    readonly label: string;
    readonly proofKeyThumbprint?: string | undefined;
    readonly origin?: string | undefined;
    readonly keyBoundOnly?: boolean;
  }) {
    const codeHash = sha256(normalizeCode(input.code));
    return yield* update((file, now) => {
      const grant = file.codes.find((code) => code.codeHash === codeHash);
      if (!grant || (input.keyBoundOnly && grant.proofKeyThumbprint === undefined)) return Effect.fail(new PairingRejected());
      // A bound code is useless without its key: a wrong key leaves it unspent for its owner.
      if (grant.proofKeyThumbprint !== undefined && grant.proofKeyThumbprint !== input.proofKeyThumbprint) return Effect.fail(new PairingRejected());
      const spent = { ...file, codes: file.codes.filter((code) => code !== grant) };
      const label = input.label || "client";
      const origin = input.origin === undefined ? {} : { origin: input.origin };
      if (grant.proofKeyThumbprint !== undefined) {
        return Effect.succeed(
          addSession(spent, now, {
            label,
            audience: "client",
            scopes: knownScopes(grant.scopes).filter((scope) => PROOF_BOUND_SCOPES.includes(scope)),
            proofKeyThumbprint: grant.proofKeyThumbprint,
            expiresAt: new Date(now + KEY_BOUND_SESSION_TTL_MS).toISOString(),
            ...(grant.connect === undefined ? {} : { connect: grant.connect }),
            ...origin,
          }),
        );
      }
      // A code bound to no key grants what it says, bound to the requester's key if it proved one.
      const bound = input.proofKeyThumbprint === undefined ? {} : { proofKeyThumbprint: input.proofKeyThumbprint, keyFrom: "pairing" as const, expiresAt: new Date(now + PAGE_SESSION_IDLE_MS).toISOString() };
      return Effect.succeed(addSession(spent, now, { label, audience: "client", scopes: grant.scopes, ...bound, ...origin }));
    });
  });

  const mintMcpToken = Effect.fn("AuthStore.mintMcpToken")(function* (label: string, options: { readonly ttlMs?: number } = {}) {
    return yield* update((file, now) =>
      Effect.succeed(
        addSession(file, now, {
          label,
          audience: "mcp",
          scopes: MCP_SCOPES,
          ...(options.ttlMs === undefined ? {} : { expiresAt: new Date(now + options.ttlMs).toISOString() }),
        }),
      ),
    );
  });

  const authenticate = Effect.fn("AuthStore.authenticate")(function* (
    token: string,
    audience: SessionAudience,
    proofKeyThumbprint?: string | undefined,
  ) {
    const tokenHash = sha256(token);
    const found = (yield* readLive).sessions.find((session) => session.tokenHash === tokenHash);
    if (!found || found.audience !== audience) return undefined;
    if (found.proofKeyThumbprint !== undefined && found.proofKeyThumbprint !== proofKeyThumbprint) return undefined;
    const now = yield* Clock.currentTimeMillis;
    if (found.lastSeenAt === null || now - Date.parse(found.lastSeenAt) > SEEN_RESOLUTION_MS) {
      const seen = { lastSeenAt: new Date(now).toISOString(), ...(found.keyFrom === "pairing" ? { expiresAt: new Date(now + PAGE_SESSION_IDLE_MS).toISOString() } : {}) };
      yield* update((file) =>
        Effect.succeed([
          { ...file, sessions: file.sessions.map((session) => (session.id === found.id ? { ...session, ...seen } : session)) },
          undefined,
        ] as const),
      );
    }
    return toSession(found);
  });

  const consumeOnce = Effect.fn("AuthStore.consumeOnce")(function* (key: string, expiresAt: number) {
    return yield* update((file) =>
      (file.used ?? []).some((entry) => entry.key === sha256(key))
        ? Effect.succeed([file, false] as const)
        : Effect.succeed([{ ...file, used: [...(file.used ?? []), { key: sha256(key), expiresAt }] }, true] as const),
    );
  });

  const issueTicket = Effect.fn("AuthStore.issueTicket")(function* (session: Session, entry: Entry) {
    const now = yield* Clock.currentTimeMillis;
    for (const [ticket, issued] of tickets) if (issued.expiresAt <= now) tickets.delete(ticket);
    const ticket = newToken();
    tickets.set(sha256(ticket), { sessionId: session.id, expiresAt: now + TICKET_TTL_MS, entry });
    return { ticket, expiresAt: new Date(now + TICKET_TTL_MS).toISOString() };
  });

  // Looks the session up again, so a ticket issued just before a revoke opens nothing.
  const redeemTicket = Effect.fn("AuthStore.redeemTicket")(function* (ticket: string, entry: Entry) {
    const key = sha256(ticket);
    const issued = tickets.get(key);
    tickets.delete(key);
    const now = yield* Clock.currentTimeMillis;
    if (!issued || issued.expiresAt <= now || issued.entry !== entry) return undefined;
    const found = (yield* readLive).sessions.find((session) => session.id === issued.sessionId);
    return found ? toSession(found) : undefined;
  });

  const list = Effect.fn("AuthStore.list")(function* (currentId: string) {
    return (yield* readLive).sessions.map((stored) => ({
      id: stored.id,
      label: stored.label,
      audience: stored.audience,
      scopes: effectiveScopes(stored),
      createdAt: stored.createdAt,
      lastSeenAt: stored.lastSeenAt,
      current: stored.id === currentId,
      // One longer than any real origin, written by hand or by a later release, shows as `unknown`
      // rather than failing the whole list; the file keeps it as written.
      ...(stored.origin === undefined ? {} : { origin: stored.origin.length > ORIGIN_MAX_LENGTH ? "unknown" : stored.origin }),
    }));
  });

  // Tells the sockets of sessions just removed, so they close.
  const closeSockets = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
    for (const id of ids) {
      for (const watcher of watchers.get(id) ?? []) yield* Deferred.succeed(watcher, undefined);
      watchers.delete(id);
    }
  });

  const revoke = Effect.fn("AuthStore.revoke")(function* (id: string) {
    yield* update((file) =>
      file.sessions.some((session) => session.id === id)
        ? Effect.succeed([{ ...file, sessions: file.sessions.filter((session) => session.id !== id) }, undefined] as const)
        : Effect.fail(new AccessError({ reason: "unknown_session" })),
    );
    yield* closeSockets([id]);
  });

  const revokeMember = Effect.fn("AuthStore.revokeMember")(function* (input: { readonly ownerId: string; readonly memberId: string; readonly changedAt: number }) {
    const ends = (connect: ConnectGrant | undefined) => connect !== undefined && connect.ownerId === input.ownerId && connect.memberId === input.memberId && connect.grantedAt <= input.changedAt;
    const ended = yield* update((file) => {
      const ending = file.sessions.filter((session) => ends(session.connect)).map((session) => session.id);
      return Effect.succeed([{ ...file, sessions: file.sessions.filter((session) => !ends(session.connect)), codes: file.codes.filter((code) => !ends(code.connect)) }, ending] as const);
    });
    yield* closeSockets(ended);
    return ended.length;
  });

  const endConnect = Effect.fn("AuthStore.endConnect")(function* (keeps: (held: KeyBound) => boolean = () => false) {
    const ends = (held: KeyBound & Pick<Session, "proofKeyThumbprint" | "keyFrom">) => viaConnect(held) && !keeps(held);
    // Only sockets open before the read can be judged by it; one opened since waits for the next call.
    const watched = [...watchers.keys()];
    const now = yield* readLive;
    // Writes only when something ends, so the link watch can run this on every look.
    const { ended, left } =
      now.sessions.some(ends) || now.codes.some(ends)
        ? yield* update((file) => {
            const sessions = file.sessions.filter((session) => !ends(session));
            return Effect.succeed([{ ...file, sessions, codes: file.codes.filter((code) => !ends(code)) }, { ended: file.sessions.length - sessions.length, left: sessions }] as const);
          })
        : { ended: 0, left: now.sessions };
    const ids = new Set(left.map((session) => session.id));
    yield* closeSockets(watched.filter((id) => !ids.has(id)));
    return ended;
  });

  const revoked = (sessionId: string) =>
    Effect.acquireUseRelease(
      Effect.gen(function* () {
        const watcher = yield* Deferred.make<void>();
        watchers.set(sessionId, (watchers.get(sessionId) ?? new Set()).add(watcher));
        return watcher;
      }),
      // A revoke that landed before the watcher was added finds no watcher, so check again after
      // adding it. A file that can't be read counts as revoked: the socket closes.
      (watcher) =>
        readLive.pipe(
          Effect.map((file) => file.sessions.some((session) => session.id === sessionId)),
          Effect.orElseSucceed(() => false),
          Effect.flatMap((live) => (live ? Deferred.await(watcher) : Effect.void)),
        ),
      (watcher) => Effect.sync(() => void watchers.get(sessionId)?.delete(watcher)),
    );

  // Reads the file only while a socket is open, and writes only when a page's session is a day
  // past its last push.
  const keepOpenSessions = Effect.gen(function* () {
    const open = new Set([...watchers].filter(([, sockets]) => sockets.size > 0).map(([id]) => id));
    if (open.size === 0) return;
    const due = (now: number) => (session: typeof StoredSession.Type) =>
      session.keyFrom === "pairing" && open.has(session.id) && session.expiresAt !== undefined && Date.parse(session.expiresAt) < now + PAGE_SESSION_IDLE_MS - OPEN_SOCKET_REFRESH_MS;
    if (!(yield* readLive).sessions.some(due(yield* Clock.currentTimeMillis))) return;
    yield* update((file, now) =>
      Effect.succeed([{ ...file, sessions: file.sessions.map((session) => (due(now)(session) ? { ...session, expiresAt: new Date(now + PAGE_SESSION_IDLE_MS).toISOString() } : session)) }, undefined] as const),
    );
  }).pipe(Effect.withSpan("AuthStore.keepOpenSessions"));

  return AuthStore.of({ createPairingCode, cancelPairingCode, pairingCodeWaiting, delegatePairingCode, pair, mintMcpToken, authenticate, consumeOnce, issueTicket, redeemTicket, list, revoke, revokeMember, endConnect, revoked, keepOpenSessions });
});

export const layer = Layer.effect(AuthStore, make);
