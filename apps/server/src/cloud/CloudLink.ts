import { join } from "node:path";
import { boundedLifetime, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { RelayError, relayClient } from "@runnerbox/connect/relay";
import {
  cloudUserIsOwner,
  CONNECT_ROLE_SCOPES,
  CONNECT_TYP,
  ConnectPolicy,
  type ConnectPolicyView,
  environmentAudience,
  HealthRequestPayload,
  IsoTime,
  LINK_REMOVED,
  LinkRemovedAnswer,
  MintRequestPayload,
  OrgId,
  type OrgOwner,
  Owner,
  ownerOrPersonal,
  RevokeProofPayload,
  UserId,
} from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as AuthStore from "../auth/AuthStore.ts";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";

// This environment's link to a Runnerbox Connect relay, for one owner: a person, or an
// organization whose members the relay vouches for. The environment holds its own signing key; the
// relay knows only the public half. The relay may ask for a credential for a member, and the
// environment checks every such request before minting a one-time code that only the requesting
// client's key can redeem, granting the scopes its own table gives the role, nothing more.

export class CloudLinkError extends Schema.TaggedError<CloudLinkError>()("CloudLinkError", {
  operation: Schema.Literals(["read", "write", "key", "relay"]),
  cause: Schema.Defect(),
}) {
  // A relay's refusal already says it's the relay's; anything else gets that said for it.
  override get message() {
    if (this.operation !== "relay") return `Couldn't ${this.operation === "key" ? "load this environment's key" : `${this.operation} the Connect link`}.`;
    if (this.cause instanceof RelayError) return this.cause.message;
    return `The relay refused: ${this.cause instanceof Error ? this.cause.message : "unknown error"}`;
  }
}

export class NotLinked extends Schema.TaggedError<NotLinked>()("NotLinked", {}) {
  override get message() {
    return "This environment isn't linked to Runnerbox Connect.";
  }
}

export class AlreadyLinked extends Schema.TaggedError<AlreadyLinked>()("AlreadyLinked", {}) {
  override get message() {
    return "This environment is already linked. Run `runnerbox unlink` first, then link again.";
  }
}

const RelayRequest = Schema.Literals(["mint", "health", "revoke"]);

export class ConnectProofRejected extends Schema.TaggedError<ConnectProofRejected>()("ConnectProofRejected", {
  request: RelayRequest,
}) {}

export class ConnectProofReplayed extends Schema.TaggedError<ConnectProofReplayed>()("ConnectProofReplayed", {
  request: RelayRequest,
}) {}

export const LinkState = Schema.Struct({
  relayUrl: Schema.String,
  relayIssuer: Schema.String,
  relayPublicKey: Schema.String,
  // The owner's ID, kept for a server a release older, which reads only this. For an organization
  // that server then refuses every mint, since no member's ID is the organization's.
  cloudUserId: Schema.String,
  httpBaseUrl: Schema.String,
  // Optional so links made before recovery existed still read; they register once they have it.
  tunnelId: Schema.optionalKey(Schema.String),
  connectorToken: Schema.String,
  // The loopback port `cloudflared` sends tunnel traffic to: a listener of its own that serves
  // only Connect, separate from the one apps and agents use on this machine.
  tunnelPort: Schema.Int,
  linkedAt: Schema.String,
  // The owner's consent, for this link alone, to let the relay check this machine's GitHub access,
  // which sends it the signed-in user's GitHub token: for event delivery, and later bot passes.
  // Absent means no, so a link made before it existed, or a file a server without it rewrote, is off.
  relayChecksGitHubAccess: Schema.optionalKey(Schema.Boolean),
  // Who the link is for, and the member who made it. Every link stores its owner; a link made
  // before owners, or a file a server a release older rewrote, has neither.
  owner: Schema.optionalKey(Owner),
  linkedBy: Schema.optionalKey(UserId),
}).check(cloudUserIsOwner);
export type LinkState = typeof LinkState.Type;
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(LinkState));
const decodeMintRequest = Schema.decodeUnknownEffect(MintRequestPayload);
const decodeHealthRequest = Schema.decodeUnknownEffect(HealthRequestPayload);
const decodeRevokeRequest = Schema.decodeUnknownEffect(RevokeProofPayload);
const isOrgId = Schema.is(OrgId);
const isUserId = Schema.is(UserId);

// The link's owner. Without a stored one (a server a release older dropped it when rewriting the
// file, or the link predates owners) the ID says which, as Clerk prefixes organizations' and users'
// IDs. It can't widen a link: it only ever names `cloudUserId`'s own holder, an `org_` ID reads as
// that organization and any other ID as that one person, and `link` keeps a personal link only for
// the signed-in user's own ID, so no person's link reads back as an organization's.
export const ownerOf = (state: LinkState): Owner => state.owner ?? (isOrgId(state.cloudUserId) ? { kind: "org", id: state.cloudUserId } : { kind: "user", id: state.cloudUserId });
const sameOwner = (a: Owner, b: Owner) => a.kind === b.kind && a.id === b.id;

// The owner's bounds on Connect sessions live in a file of their own, which a server a release
// older never reads or rewrites, so they can't be dropped along the way. They hold only for the
// link made at `linkedAt`. A link without them, made before them or by a server that didn't write
// them, grants members' scopes alone and no repository, until the owner sets them.
const PolicyFile = Schema.Struct({ v: Schema.Literal(1), linkedAt: Schema.String, ...ConnectPolicy.fields });
const decodePolicy = Schema.decodeUnknownEffect(Schema.fromJsonString(PolicyFile));
const UNSET: ConnectPolicy = { membersOnly: true, githubAccounts: [] };
// Written when the relay answers that it removed the link made at `linkedAt` without this machine.
// The link's files stay for the owner to look at, but the link reads as gone: no tunnel, no Connect
// session, no signed call to the relay, until the owner unlinks or links again.
const EndedFile = Schema.Struct({ v: Schema.Literal(1), linkedAt: Schema.String, unlinkedAt: IsoTime, learnedAt: IsoTime });
const decodeEnded = Schema.decodeUnknownEffect(Schema.fromJsonString(EndedFile));
const decodeRemoved = Schema.decodeUnknownOption(LinkRemovedAnswer);
// The relay's answer that the link is gone, told apart from an outage, which keeps the link, with
// when the relay removed it if it said.
const removal = (cause: unknown): { readonly unlinkedAt: string | undefined } | undefined =>
  cause instanceof RelayError && cause.status === LINK_REMOVED.status && cause.code === LINK_REMOVED.error
    ? { unlinkedAt: Option.getOrUndefined(decodeRemoved(cause.body))?.unlinkedAt }
    : undefined;

// Bounds that turn members-only on or drop an account grant less than before, so admin sessions end.
const narrows = (was: ConnectPolicy, next: ConnectPolicy) =>
  (next.membersOnly && !was.membersOnly) || was.githubAccounts.some((login) => !next.githubAccounts.some((kept) => kept.toLowerCase() === login.toLowerCase()));

// A Connect credential must be redeemed at once; the client is waiting on the relay's answer.
const CREDENTIAL_TTL_MS = 2 * 60_000;
const LINK_PROOF_SECONDS = 120;

// `owner` is an organization to link for; without it, the signed-in person. `userId` is that
// person as the relay's `owners()` answered; a relay older than owners has no such answer, and then
// any user's ID it links for is kept, since only a user's ID can read back as a person's link.
type LinkInput = {
  readonly relayUrl: string;
  readonly accessToken: string;
  readonly userId?: string;
  readonly tunnelPort: number;
  readonly relayChecksGitHubAccess?: boolean;
  readonly owner?: OrgOwner;
  readonly policy?: ConnectPolicy;
};

export class CloudLink extends Context.Service<
  CloudLink,
  {
    // The live link: null when not linked, or when the relay removed it (`ended`).
    readonly state: Effect.Effect<LinkState | null, CloudLinkError>;
    // The link the relay removed without this machine, kept for the owner to look at, and when.
    readonly ended: Effect.Effect<{ readonly link: LinkState; readonly unlinkedAt: string; readonly learnedAt: string } | null, CloudLinkError>;
    // A new link starts with the relay's GitHub access check off unless `relayChecksGitHubAccess`
    // says otherwise, and with `policy` or members-only. Linking and unlinking both end every
    // Connect session, so none outlives the link it was minted through. A link the relay removed
    // can be linked over, or unlinked, which then only clears this machine's files.
    readonly link: (input: LinkInput) => Effect.Effect<LinkState, CloudLinkError | AlreadyLinked>;
    readonly unlink: Effect.Effect<void, CloudLinkError | NotLinked>;
    // Which Connect sessions and credentials the link as it stands now admits: only ones minted
    // through this very link, and none holding review settings while members only is on. None
    // when not linked, or when the link or its bounds can't be read.
    readonly admitter: Effect.Effect<(held: AuthStore.KeyBound) => boolean>;
    readonly admits: (session: AuthStore.KeyBound) => Effect.Effect<boolean>;
    // Turns the owner's consent to the relay's GitHub access check on or off, for the current link.
    readonly setRelayChecksGitHubAccess: (allowed: boolean) => Effect.Effect<LinkState, CloudLinkError | NotLinked>;
    // The owner's bounds on Connect sessions for the current link; members-only when not linked.
    readonly policy: Effect.Effect<ConnectPolicyView, CloudLinkError>;
    // Bounds that grant less end, in the same step, every Connect session and credential they'd
    // no longer grant.
    readonly setPolicy: (policy: ConnectPolicy) => Effect.Effect<ConnectPolicyView, CloudLinkError | NotLinked>;
    // The calls below are signed with the environment's key. One the relay answers with
    // LINK_REMOVED marks the link ended (`ended`), ends every Connect session, and fails NotLinked.
    // Asks the relay to send an alert wherever the linked owner connected, such as Slack. Signed
    // with the environment's key, so it needs no sign-in. False when the relay didn't send it.
    readonly notify: (alert: { readonly kind: string; readonly title: string }) => Effect.Effect<boolean, CloudLinkError | NotLinked>;
    // Tells the relay this host can replace its tunnel, and whether the relay reclaimed it.
    readonly registerRecovery: Effect.Effect<{ readonly tunnelReleased: boolean }, CloudLinkError | NotLinked>;
    // Asks for a replacement under the same hostname, and stores its connector token.
    readonly replaceTunnel: Effect.Effect<LinkState, CloudLinkError | NotLinked>;
    readonly mint: (proof: string) => Effect.Effect<{ credential: string; expiresAt: string; proof: string }, CloudLinkError | NotLinked | ConnectProofRejected | ConnectProofReplayed>;
    readonly health: (proof: string) => Effect.Effect<{ checkedAt: string; descriptor: EnvironmentIdentity.EnvironmentIdentity["Service"]["descriptor"]; proof: string }, CloudLinkError | NotLinked | ConnectProofRejected | ConnectProofReplayed>;
    // Ends a member's sessions through this link, as the relay asks when they leave the
    // organization or change role.
    readonly revoke: (proof: string) => Effect.Effect<{ revoked: number }, CloudLinkError | NotLinked | ConnectProofRejected | ConnectProofReplayed>;
  }
>()("runnerbox/server/CloudLink") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const { descriptor, key } = yield* EnvironmentIdentity.EnvironmentIdentity;
  const auth = yield* AuthStore.AuthStore;
  const statePath = join(serverDir, "connect.json");
  const policyPath = join(serverDir, "connect-policy.json");
  const endedPath = join(serverDir, "connect-ended.json");
  const audience = environmentAudience(descriptor.environmentId);
  const promise = <A>(operation: CloudLinkError["operation"], run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new CloudLinkError({ operation, cause }) });
  const seconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1000)));
  const writeError = Effect.mapError((cause: unknown) => new CloudLinkError({ operation: "write", cause }));

  // A missing file reads as empty: not linked yet.
  const readOrEmpty = (path: string) =>
    fs.readFileString(path).pipe(Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed("") : Effect.fail(error))));

  const readError = Effect.mapError((cause: unknown) => new CloudLinkError({ operation: "read", cause }));
  // The link on disk, live or ended.
  const stored = readOrEmpty(statePath).pipe(
    Effect.flatMap((text) => (text === "" ? Effect.succeed(null) : decodeState(text))),
    readError,
  );
  // The relay's removal of `current`, if it said so; a marker for an earlier link is ignored.
  const endedOf = (current: LinkState) =>
    readOrEmpty(endedPath).pipe(
      Effect.flatMap((text) => (text === "" ? Effect.succeed(null) : decodeEnded(text))),
      Effect.map((file) => (file === null || file.linkedAt !== current.linkedAt ? null : file)),
      readError,
    );
  const ended = Effect.gen(function* () {
    const current = yield* stored;
    const file = current === null ? null : yield* endedOf(current);
    return current === null || file === null ? null : { link: current, unlinkedAt: file.unlinkedAt, learnedAt: file.learnedAt };
  });
  const state = Effect.gen(function* () {
    const current = yield* stored;
    return current === null || (yield* endedOf(current)) !== null ? null : current;
  });

  const linked = state.pipe(Effect.flatMap((current) => (current === null ? Effect.fail(new NotLinked()) : Effect.succeed(current))));

  // A file that can't be read fails the read, so nothing is granted past bounds it can't see, and
  // mints are refused until the owner sets the bounds again.
  const policyOf = (current: LinkState) =>
    readOrEmpty(policyPath).pipe(
      Effect.flatMap((text) => (text === "" ? Effect.succeed(null) : decodePolicy(text))),
      Effect.map((file): ConnectPolicy => (file === null || file.linkedAt !== current.linkedAt ? UNSET : { membersOnly: file.membersOnly, githubAccounts: file.githubAccounts })),
      Effect.mapError((cause) => new CloudLinkError({ operation: "read", cause })),
    );
  const viewOf = (current: LinkState, policy: ConnectPolicy): ConnectPolicyView => ({ relayUrl: current.relayUrl, owner: ownerOf(current), ...policy });
  const writePolicy = (linkedAt: string, policy: ConnectPolicy) => writeFileAtomic(fs, policyPath, JSON.stringify({ v: 1, linkedAt, ...policy }, null, 2)).pipe(writeError);
  const endConnect = (keeps?: (held: AuthStore.KeyBound) => boolean) => auth.endConnect(keeps).pipe(writeError);
  const holdsReviewSettings = (held: AuthStore.KeyBound) => held.scopes.includes("reviews:configure");

  // Changes the stored link from what's on disk now, one change at a time, so a tunnel replaced
  // while the owner changes a setting keeps both.
  const writing = yield* Semaphore.make(1);
  const rewrite = (change: (current: LinkState) => LinkState) =>
    writing.withPermits(1)(
      Effect.gen(function* () {
        const next = change(yield* linked);
        yield* writeFileAtomic(fs, statePath, JSON.stringify(next, null, 2)).pipe(writeError);
        return next;
      }),
    );

  // Signed with the environment's key, so it needs no sign-in.
  const signUnlink = Effect.fnUntraced(function* (relayIssuer: string) {
    const now = yield* seconds;
    return yield* promise("key", () =>
      signJwt({
        privateKey: key.privateKey,
        typ: CONNECT_TYP.unlinkProof,
        payload: { iss: audience, aud: relayIssuer, sub: descriptor.environmentId, jti: crypto.randomUUID(), iat: now, exp: now + LINK_PROOF_SECONDS, environmentId: descriptor.environmentId },
      }),
    );
  });

  // Marks `current` ended, if it's still the link on disk, and ends every Connect session.
  const markEnded = (current: LinkState, unlinkedAt: string | undefined) =>
    writing.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* stored)?.linkedAt !== current.linkedAt) return;
        const learnedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
        yield* writeFileAtomic(fs, endedPath, JSON.stringify({ v: 1, linkedAt: current.linkedAt, unlinkedAt: unlinkedAt ?? learnedAt, learnedAt }, null, 2)).pipe(writeError);
        yield* endConnect();
        yield* Effect.logWarning(`Runnerbox Connect: the relay removed this machine's link${unlinkedAt === undefined ? "" : ` at ${unlinkedAt}`}. No Connect session is served; \`runnerbox link-status\` shows it.`);
      }),
    );
  // A signed call to the relay for `current`. Its answer that the link is gone ends the link here;
  // any other failure, an outage among them, leaves it.
  const signedCall = <A>(current: LinkState, run: () => Promise<A>) =>
    promise("relay", run).pipe(
      Effect.catchTag("CloudLinkError", (error) => {
        const removed = removal(error.cause);
        return removed === undefined ? Effect.fail(error) : markEnded(current, removed.unlinkedAt).pipe(Effect.andThen(Effect.fail(new NotLinked())));
      }),
    );

  // A machine already linked keeps its link: replacing it here could break a good link for a bad one.
  const link = Effect.fn("CloudLink.link")(function* (input: LinkInput) {
    if ((yield* state) !== null) return yield* new AlreadyLinked();
    if (input.userId !== undefined && !isUserId(input.userId)) return yield* new CloudLinkError({ operation: "relay", cause: new Error("it named someone other than a user as signed in.") });
    const relay = relayClient(input.relayUrl);
    const { publicKey, privateKey } = key;
    const { relayIssuer } = yield* promise("relay", () => relay.config());
    const { challenge } = yield* promise("relay", () => relay.linkChallenge(input.accessToken, input.owner));
    const now = yield* seconds;
    // The tunnel points only at the loopback listener that serves Connect alone. The machine signs
    // the owner it means to join, so the relay can't link it to another.
    const proof = yield* promise("key", () =>
      signJwt({
        privateKey,
        typ: CONNECT_TYP.linkProof,
        payload: {
          iss: audience,
          aud: relayIssuer,
          sub: descriptor.environmentId,
          jti: crypto.randomUUID(),
          iat: now,
          exp: now + LINK_PROOF_SECONDS,
          challenge,
          environmentId: descriptor.environmentId,
          environmentPublicKey: publicKey,
          descriptor,
          origin: { localHttpHost: "127.0.0.1", localHttpPort: input.tunnelPort },
          ...(input.owner === undefined ? {} : { owner: input.owner }),
        },
      }),
    );
    const response = yield* promise("relay", () => relay.link(input.accessToken, proof));
    if (response.environmentId !== descriptor.environmentId || response.relayIssuer !== relayIssuer) {
      return yield* new CloudLinkError({ operation: "relay", cause: new Error("The relay answered for another environment.") });
    }
    // A link for another owner than the one asked for is undone and never kept: a relay older than
    // owners links an organization's request to the person instead. A personal link must be the
    // signed-in person's own, so it can't later read as an organization's.
    const linkedFor = ownerOrPersonal(response.owner, response.cloudUserId);
    const asked: Owner | null = input.owner ?? (input.userId === undefined ? null : { kind: "user", id: input.userId });
    if (asked === null ? linkedFor.kind !== "user" || !isUserId(linkedFor.id) : !sameOwner(linkedFor, asked)) {
      const undone = yield* signUnlink(relayIssuer).pipe(
        Effect.flatMap((undo) => promise("relay", () => relay.unlink(undo))),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      const said = undone
        ? "it linked this machine to another owner than the one asked for, so the link was undone."
        : "it linked this machine to another owner than the one asked for, and undoing that failed: the relay still holds that link and its tunnel. Nothing was saved on this machine.";
      return yield* new CloudLinkError({ operation: "relay", cause: new Error(said) });
    }
    // A new link never carries over the consent given for an earlier one.
    const linkedAt = new Date(now * 1000).toISOString();
    const next = { ...response, owner: linkedFor, relayUrl: input.relayUrl, tunnelPort: input.tunnelPort, linkedAt, ...(input.relayChecksGitHubAccess === true ? { relayChecksGitHubAccess: true } : {}) };
    const { environmentId: _id, ...stored } = next;
    // The bounds are written before the link, so there's never a link without them.
    yield* writing.withPermits(1)(
      fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
        writeError,
        Effect.andThen(writePolicy(linkedAt, input.policy ?? UNSET)),
        Effect.andThen(writeFileAtomic(fs, statePath, JSON.stringify(stored, null, 2)).pipe(writeError)),
        Effect.andThen(fs.remove(endedPath, { force: true }).pipe(writeError)),
        Effect.andThen(endConnect()),
      ),
    );
    return stored;
  });

  // Local state goes only once the relay has agreed, so a failed attempt can be retried. For a link
  // the relay said it removed, the unlink is still sent, since anything that answers for the relay
  // can say that, but its failure doesn't keep the files.
  const unlink = Effect.gen(function* () {
    const current = yield* stored;
    if (current === null) return yield* new NotLinked();
    const proof = yield* signUnlink(current.relayIssuer);
    const send = () => relayClient(current.relayUrl).unlink(proof);
    yield* (yield* endedOf(current)) === null ? signedCall(current, send).pipe(Effect.catchTag("NotLinked", () => Effect.void)) : promise("relay", send).pipe(Effect.timeout("10 seconds"), Effect.ignore);
    yield* writing.withPermits(1)(
      fs.remove(statePath).pipe(
        Effect.andThen(fs.remove(policyPath, { force: true })),
        Effect.andThen(fs.remove(endedPath, { force: true })),
        writeError,
        Effect.andThen(endConnect()),
      ),
    );
  }).pipe(Effect.withSpan("CloudLink.unlink"));

  // A session from an earlier link, even one for the same owner, is refused, also when a file
  // another process rewrote brought it back, and so is one holding review settings once members
  // only is on.
  const admitter = Effect.gen(function* () {
    const current = yield* state;
    if (current === null) return () => false;
    const { membersOnly } = yield* policyOf(current);
    const owner = ownerOf(current);
    return (held: AuthStore.KeyBound) =>
      held.connect !== undefined && held.connect.ownerId === owner.id && held.connect.linkedAt === current.linkedAt && !(membersOnly && holdsReviewSettings(held));
  }).pipe(Effect.orElseSucceed(() => () => false));
  const admits = (session: AuthStore.KeyBound) => admitter.pipe(Effect.map((admitted) => admitted(session)));

  const notify = Effect.fn("CloudLink.notify")(function* (alert: { readonly kind: string; readonly title: string }) {
    const current = yield* linked;
    const now = yield* seconds;
    const proof = yield* promise("key", () =>
      signJwt({
        privateKey: key.privateKey,
        typ: CONNECT_TYP.notify,
        payload: { iss: audience, aud: current.relayIssuer, sub: descriptor.environmentId, jti: crypto.randomUUID(), iat: now, exp: now + LINK_PROOF_SECONDS, environmentId: descriptor.environmentId, cloudUserId: current.cloudUserId, owner: ownerOf(current), alert: { kind: alert.kind, title: alert.title.slice(0, 300) } },
      }),
    );
    return (yield* signedCall(current, () => relayClient(current.relayUrl).notify(proof))).sent;
  });

  const signRecovery = Effect.fnUntraced(function* (typ: string, current: LinkState) {
    const { privateKey } = key;
    const now = yield* seconds;
    return yield* promise("key", () =>
      signJwt({
        privateKey,
        typ,
        payload: {
          iss: audience,
          aud: current.relayIssuer,
          sub: descriptor.environmentId,
          jti: crypto.randomUUID(),
          iat: now,
          exp: now + LINK_PROOF_SECONDS,
          environmentId: descriptor.environmentId,
          cloudUserId: current.cloudUserId,
          owner: ownerOf(current),
          tunnelId: current.tunnelId ?? null,
          origin: { localHttpHost: "127.0.0.1", localHttpPort: current.tunnelPort },
        },
      }),
    );
  });

  const registerRecovery = Effect.gen(function* () {
    const current = yield* linked;
    const proof = yield* signRecovery(CONNECT_TYP.recovery, current);
    return yield* signedCall(current, () => relayClient(current.relayUrl).registerRecovery(proof));
  }).pipe(Effect.withSpan("CloudLink.registerRecovery"));

  const replaceTunnel = Effect.gen(function* () {
    const current = yield* linked;
    const proof = yield* signRecovery(CONNECT_TYP.replace, current);
    const replaced = yield* signedCall(current, () => relayClient(current.relayUrl).replaceTunnel(proof));
    return yield* rewrite((latest) => ({ ...latest, tunnelId: replaced.tunnelId, connectorToken: replaced.connectorToken }));
  }).pipe(Effect.withSpan("CloudLink.replaceTunnel"));

  const setRelayChecksGitHubAccess = Effect.fn("CloudLink.setRelayChecksGitHubAccess")(function* (allowed: boolean) {
    return yield* rewrite(({ relayChecksGitHubAccess: _was, ...rest }) => (allowed ? { ...rest, relayChecksGitHubAccess: true } : rest));
  });

  const policy = Effect.gen(function* () {
    const removed = yield* ended;
    if (removed !== null) return { ...viewOf(removed.link, UNSET), unlinkedByRelayAt: removed.unlinkedAt };
    const current = yield* state;
    if (current === null) return { relayUrl: null, owner: null, ...UNSET };
    return viewOf(current, yield* policyOf(current));
  });

  // Under the lock mints take too, so no credential is minted from the bounds being replaced. Bounds
  // that couldn't be read may have granted anything, so replacing them ends admin sessions.
  const setPolicy = Effect.fn("CloudLink.setPolicy")(function* (next: ConnectPolicy) {
    return yield* writing.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* linked;
        const narrowed = yield* policyOf(current).pipe(Effect.map((was) => narrows(was, next)), Effect.orElseSucceed(() => true));
        yield* writePolicy(current.linkedAt, next);
        if (narrowed) yield* endConnect((held) => !holdsReviewSettings(held));
        return viewOf(current, next);
      }),
    );
  });

  // Checks a relay request: signed by the relay this environment linked to, for this environment
  // and an owner `authorized` accepts, current, short-lived, and never seen before.
  const verifyRelayRequest = Effect.fnUntraced(function* <A extends { sub: string; jti: string; iat: number; exp: number; environmentId: string; nonce?: string }>(
    request: typeof RelayRequest.Type,
    proof: string,
    typ: string,
    decode: (payload: unknown) => Effect.Effect<A, unknown>,
    authorized: (payload: A, owner: Owner) => boolean,
  ) {
    const current = yield* linked;
    const now = yield* Clock.currentTimeMillis;
    const payload = yield* Effect.tryPromise(() =>
      verifyJwt({ publicKey: current.relayPublicKey, token: proof, typ, issuer: current.relayIssuer, audience, now }),
    ).pipe(
      Effect.flatMap(decode),
      Effect.mapError(() => new ConnectProofRejected({ request })),
    );
    if (payload.environmentId !== descriptor.environmentId || !authorized(payload, ownerOf(current)) || !boundedLifetime(payload, now)) {
      return yield* new ConnectProofRejected({ request });
    }
    const expiresAt = payload.exp * 1000;
    const fresh =
      (yield* auth.consumeOnce(`relay-jti:${payload.jti}`, expiresAt).pipe(Effect.orElseSucceed(() => false))) &&
      (payload.nonce === undefined || (yield* auth.consumeOnce(`relay-nonce:${payload.nonce}`, expiresAt).pipe(Effect.orElseSucceed(() => false))));
    if (!fresh) return yield* new ConnectProofReplayed({ request });
    return { current, payload, now };
  });

  // The relay vouches that `sub` is a member of an organization owner, which the machine can't
  // check itself. For a person's own link, `sub` is that person and the owner is left out.
  const mint = Effect.fn("CloudLink.mint")(function* (proof: string) {
    const { current, payload, now } = yield* verifyRelayRequest("mint", proof, CONNECT_TYP.mintRequest, decodeMintRequest, (request, owner) => sameOwner(ownerOrPersonal(request.owner, request.sub), owner) && (owner.kind === "user" || isUserId(request.sub)));
    if (payload.cnf.jkt !== payload.clientProofKeyThumbprint || payload.scope.length !== 1 || payload.scope[0] !== "environment:connect") {
      return yield* new ConnectProofRejected({ request: "mint" });
    }
    // The role decides only which row of this machine's table applies, and members-only caps it.
    // Read and minted under the lock bounds and links are written with, so a change ends what it
    // covers and a link removed meanwhile mints nothing. The grant is dated by the relay's clock,
    // which a revoke's `changedAt` is also read from.
    const owner = ownerOf(current);
    const { role, code } = yield* writing.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* state)?.linkedAt !== current.linkedAt) return yield* new ConnectProofRejected({ request: "mint" });
        const role = (yield* policyOf(current)).membersOnly ? "member" : payload.role;
        const code = yield* auth
          .createPairingCode(CONNECT_ROLE_SCOPES[role], { proofKeyThumbprint: payload.clientProofKeyThumbprint, ttlMs: CREDENTIAL_TTL_MS, connect: { ownerId: owner.id, memberId: payload.sub, role, grantedAt: payload.iat, linkedAt: current.linkedAt } })
          .pipe(writeError);
        return { role, code };
      }),
    );
    const iat = Math.floor(now / 1000);
    const exp = Math.floor(Date.parse(code.expiresAt) / 1000);
    const signed = yield* promise("key", () =>
      signJwt({
        privateKey: key.privateKey,
        typ: CONNECT_TYP.mintResponse,
        payload: {
          iss: audience,
          aud: current.relayIssuer,
          sub: descriptor.environmentId,
          jti: crypto.randomUUID(),
          iat,
          exp,
          environmentId: descriptor.environmentId,
          clientProofKeyThumbprint: payload.clientProofKeyThumbprint,
          requestNonce: payload.nonce,
          credential: code.code,
          // What was granted, so the relay sees when the machine granted less than it asked.
          memberId: payload.sub,
          ...(owner.kind === "org" ? { owner } : {}),
          role,
          scopes: code.scopes,
        },
      }),
    );
    return { credential: code.code, expiresAt: new Date(exp * 1000).toISOString(), proof: signed };
  });

  // The relay checks status for the owner, so `sub` is the owner's ID.
  const health = Effect.fn("CloudLink.health")(function* (proof: string) {
    const { current, payload, now } = yield* verifyRelayRequest("health", proof, CONNECT_TYP.healthRequest, decodeHealthRequest, (request, owner) => request.sub === owner.id);
    if (payload.scope.length !== 1 || payload.scope[0] !== "environment:status") return yield* new ConnectProofRejected({ request: "health" });
    const checkedAt = new Date(now).toISOString();
    const signed = yield* promise("key", () =>
      signJwt({
        privateKey: key.privateKey,
        typ: CONNECT_TYP.healthResponse,
        payload: { iss: audience, aud: current.relayIssuer, sub: descriptor.environmentId, jti: crypto.randomUUID(), iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 60, environmentId: descriptor.environmentId, requestNonce: payload.nonce, checkedAt },
      }),
    );
    return { checkedAt, descriptor, proof: signed };
  });

  // Only removes: it ends sessions granted at or before `changedAt`, so a late or repeated revoke
  // can't end one minted after the change, at the role it left.
  const revoke = Effect.fn("CloudLink.revoke")(function* (proof: string) {
    const { payload } = yield* verifyRelayRequest("revoke", proof, CONNECT_TYP.revoke, decodeRevokeRequest, (request, owner) => sameOwner(request.owner, owner) && isUserId(request.sub));
    const revoked = yield* auth.revokeMember({ ownerId: payload.owner.id, memberId: payload.sub, changedAt: payload.changedAt }).pipe(writeError);
    return { revoked };
  });

  return CloudLink.of({ state, ended, link, unlink, admitter, admits, setRelayChecksGitHubAccess, policy, setPolicy, notify, registerRecovery, replaceTunnel, mint, health, revoke });
});

export const layer = Layer.effect(CloudLink, make);
