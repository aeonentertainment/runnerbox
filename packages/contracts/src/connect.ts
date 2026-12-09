import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { cloudUserIsOwner, ConnectRole, OrgId, OrgOwner, Owner, shownItems, UserId } from "./connectOwner.ts";
import { EnvironmentDescriptor } from "./environment.ts";
import { IsoTime, ShownUrl } from "./shownText.ts";

// Runnerbox Connect: what the relay, an environment and a client send each other. The relay
// brokers identity and tunnels; it never holds an environment session and proxies no app traffic.

// The `typ` header of each signed message, so a token minted for one step can't stand in for another.
export const CONNECT_TYP = {
  linkProof: "rbx-env-link+jwt",
  unlinkProof: "rbx-env-unlink+jwt",
  mintRequest: "rbx-relay-mint+jwt",
  mintResponse: "rbx-env-mint+jwt",
  healthRequest: "rbx-relay-health+jwt",
  healthResponse: "rbx-env-health+jwt",
  recovery: "rbx-env-recovery+jwt",
  replace: "rbx-env-replace+jwt",
  notify: "rbx-env-notify+jwt",
  revoke: "rbx-relay-revoke+jwt",
} as const;

// A DPoP proof of the client's key, sent when redeeming a Connect credential and with every
// request made on the session it buys.
export const DPOP_HEADER = "dpop";

export const environmentAudience = (environmentId: string) => `rbx-env:${environmentId}`;

const Registered = {
  iss: Schema.String,
  aud: Schema.String,
  sub: Schema.String,
  jti: Schema.String,
  iat: Schema.Number,
  exp: Schema.Number,
};

// Where the connector sends tunnel traffic. Only loopback is accepted, so a tunnel can't expose
// another service on the environment's network.
export const TunnelOrigin = Schema.Struct({ localHttpHost: Schema.String, localHttpPort: Schema.Int });
export type TunnelOrigin = typeof TunnelOrigin.Type;

// Signed by the environment's key: "link me to the user who holds this challenge". `owner` is the
// organization the machine means to join, so the relay can't swap it; it must equal the
// challenge's. Absent means the signed-in user's own link, as from a machine older than owners.
export const LinkProofPayload = Schema.Struct({
  ...Registered,
  challenge: Schema.String,
  environmentId: Schema.String,
  environmentPublicKey: Schema.String,
  descriptor: EnvironmentDescriptor,
  origin: TunnelOrigin,
  owner: Schema.optionalKey(OrgOwner),
});
export type LinkProofPayload = typeof LinkProofPayload.Type;

export const UnlinkProofPayload = Schema.Struct({ ...Registered, environmentId: Schema.String });

// Signed by the relay: "mint a credential for this user, bound to this client key". `sub` is the
// member asking, for the organization `owner`, or for their own link when it's absent (as from a
// relay older than owners). A relay that names no role reads as asking for a member, the reading it
// always asked for.
export const MintRequestPayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  clientProofKeyThumbprint: Schema.String,
  cnf: Schema.Struct({ jkt: Schema.String }),
  nonce: Schema.String,
  scope: Schema.Array(Schema.Literal("environment:connect")),
  owner: Schema.optionalKey(OrgOwner),
  role: ConnectRole.pipe(Schema.withDecodingDefaultKey(Effect.succeed("member" as const))),
});
export type MintRequestPayload = typeof MintRequestPayload.Type;

// Signed by the environment, binding its answer to the relay's nonce and the client's key, and
// saying whom it minted for and what it granted. A machine older than owners leaves those four out;
// it grants only reading, to its linked user. Scopes are strings, so a relay older than a scope
// still reads the answer.
export const MintResponsePayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  clientProofKeyThumbprint: Schema.String,
  requestNonce: Schema.String,
  credential: Schema.String,
  memberId: Schema.optionalKey(UserId),
  owner: Schema.optionalKey(OrgOwner),
  role: Schema.optionalKey(ConnectRole),
  scopes: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(64))).check(Schema.isMaxLength(32))),
});
export const MintResponse = Schema.Struct({ credential: Schema.String, expiresAt: Schema.String, proof: Schema.String });
export type MintResponse = typeof MintResponse.Type;

export const HealthRequestPayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  nonce: Schema.String,
  scope: Schema.Array(Schema.Literal("environment:status")),
});
export const HealthResponsePayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  requestNonce: Schema.String,
  checkedAt: Schema.String,
});
export const HealthResponse = Schema.Struct({ checkedAt: Schema.String, descriptor: EnvironmentDescriptor, proof: Schema.String });
export type HealthResponse = typeof HealthResponse.Type;

// Signed request bodies sent to the environment's Connect endpoints.
export const SignedRequest = Schema.Struct({ proof: Schema.String });

// What a relay tells clients about how to sign in. Public values only.
export const RelayConfig = Schema.Struct({
  relayIssuer: Schema.String,
  clerkFrontendApi: Schema.String,
  cliClientId: Schema.String,
  desktopClientId: Schema.String,
  // Only on a relay that takes sign-ins from the hosted web app: the Clerk instance's publishable
  // key and the JWT template the page asks Clerk for its token with.
  clerkPublishableKey: Schema.optional(Schema.String),
  webJwtTemplate: Schema.optional(Schema.String),
  // Only on a relay that sells plans raising the link cap: the https page where they're sold.
  plansUrl: Schema.optional(ShownUrl.check(Schema.isPattern(/^https:\/\//))),
});
export type RelayConfig = typeof RelayConfig.Type;

// POST /v1/link/challenge. Without `owner`, or from a relay older than owners, the challenge is
// for the signed-in user's own link.
export const LinkChallengeRequest = Schema.Struct({ owner: Schema.optionalKey(OrgOwner) });
export const LinkChallengeResponse = Schema.Struct({ challenge: Schema.String, expiresAt: Schema.String });

// `cloudUserId` stays the owner's ID for machines a release older. A relay older than owners
// sends neither `owner` nor `linkedBy`: the link is then `cloudUserId`'s own, made by them.
export const LinkResponse = Schema.Struct({
  environmentId: Schema.String,
  cloudUserId: Schema.String,
  // Shown by `link` and `link-status`.
  httpBaseUrl: ShownUrl,
  tunnelId: Schema.String,
  // For `cloudflared` on the environment. Only the environment ever receives it.
  connectorToken: Schema.String,
  relayIssuer: Schema.String,
  relayPublicKey: Schema.String,
  owner: Schema.optionalKey(Owner),
  // The member who linked it, for an organization's machine.
  linkedBy: Schema.optionalKey(UserId),
}).check(cloudUserIsOwner);
export type LinkResponse = typeof LinkResponse.Type;

// Signed by the environment's key. `recovery` registers that the host can replace its tunnel if
// the relay reclaims it while idle, and reports what it runs; `replace` asks for that replacement.
// New machines send `owner` and keep `cloudUserId` as its ID; older ones send only `cloudUserId`.
// An organization's machine rolled back to an older server sends `cloudUserId` set to the
// organization's ID and no `owner`, which reads as a personal owner: so the relay looks a link up by
// the owner's ID alone, never by kind.
export const RecoveryProofPayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  cloudUserId: Schema.String,
  owner: Schema.optionalKey(Owner),
  tunnelId: Schema.NullOr(Schema.String),
  origin: TunnelOrigin,
}).check(cloudUserIsOwner);
export type RecoveryProofPayload = typeof RecoveryProofPayload.Type;
export const RecoveryResponse = Schema.Struct({ tunnelReleased: Schema.Boolean });
export const ReplaceResponse = Schema.Struct({ tunnelId: Schema.String, connectorToken: Schema.String });

// The relay's answer, with HTTP status 410, to a request an environment signed for a link the relay
// removed without it, such as an admin removing an organization's machine at the relay. The relay
// gives it only to a proof that verifies against the removed link's pinned key, so nobody else
// learns which links existed; any other refusal reads as an outage, and the machine keeps its link.
// The recovery, replace, notify and unlink routes answer it.
export const LINK_REMOVED = { status: 410, error: "link_removed" } as const;
export const LinkRemovedAnswer = Schema.Struct({ error: Schema.Literal(LINK_REMOVED.error), unlinkedAt: IsoTime });

// The relay's answer, with HTTP status 403, to a new link past its owner's cap: `maxLinks` is the
// cap that applied, the free one, a paid plan's or the operator's, so a client can show it. A relay
// older than paid plans sends only `error`.
export const LINK_LIMIT_REACHED = { status: 403, error: "link_limit_reached" } as const;
export const LinkLimitAnswer = Schema.Struct({ error: Schema.Literal(LINK_LIMIT_REACHED.error), maxLinks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) });

// The relay's answer, with HTTP status 403 and only `error`, to a new link its owner's own cap
// allows but the relay doesn't: it holds as many links as its operator allows in all, so no new
// free link is made. Unlinking a machine of the owner's doesn't help; the operator raises it.
export const FREE_LINK_CEILING_REACHED = { status: 403, error: "free_link_ceiling_reached" } as const;

// A relay older than owners sends neither `owner` nor `role`: every link it lists is the signed-in
// user's own. GET /v1/environments answers LinkedEnvironments, which leaves out an item this build
// can't read.
export const LinkedEnvironment = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  httpBaseUrl: Schema.String,
  linkedAt: Schema.String,
  // The key the relay pinned at link, as SPKI PEM exactly as the environment's descriptor gives it.
  // A client has the server prove it before sending a credential. Older relays don't send it.
  environmentPublicKey: Schema.optional(Schema.String),
  owner: Schema.optionalKey(Owner),
  role: Schema.optionalKey(ConnectRole),
});
export type LinkedEnvironment = typeof LinkedEnvironment.Type;
export const LinkedEnvironments = shownItems(LinkedEnvironment);
// Set to `unavailable` on a GET /v1/environments answer that lists only the person's own machines,
// because the relay couldn't read their organizations from Clerk just then. A header, since the
// answer is a bare array and older clients read it as one.
export const ORGANIZATIONS_HEADER = "runnerbox-organizations";

// GET /v1/link-usage: for each owner GET /v1/environments lists, the links it holds and the cap a
// new one would be held to. `limit` is null when the relay couldn't read the owner's plan just then.
// `plansUpTo`, the most a plan for that kind of owner gives, comes only when it's above `limit` and
// the operator hasn't fixed the owner's cap: then a plan would raise it. `organizationsUnavailable`
// is as ORGANIZATIONS_HEADER. A relay older than this answers 404.
const LinkCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const LinkUsage = Schema.Struct({ owner: Owner, used: LinkCount, limit: Schema.NullOr(LinkCount), plansUpTo: Schema.optionalKey(LinkCount) });
export type LinkUsage = typeof LinkUsage.Type;
export const LinkUsageAnswer = Schema.Struct({ owners: shownItems(LinkUsage), organizationsUnavailable: Schema.optionalKey(Schema.Boolean) });
export type LinkUsageAnswer = typeof LinkUsageAnswer.Type;

// Without `owner`, the signed-in user's own link. A status check, a GET, names an organization as
// `?org=<id>` instead (StatusQuery).
export const ConnectRequest = Schema.Struct({ clientProofKeyThumbprint: Schema.String, owner: Schema.optionalKey(OrgOwner) });
export const StatusQuery = Schema.Struct({ org: Schema.optionalKey(OrgId) });
export const ConnectResponse = Schema.Struct({
  environmentId: Schema.String,
  httpBaseUrl: Schema.String,
  credential: Schema.String,
  expiresAt: Schema.String,
});
export type ConnectResponse = typeof ConnectResponse.Type;

export const StatusResponse = Schema.Struct({
  environmentId: Schema.String,
  status: Schema.Literals(["online", "offline"]),
  checkedAt: Schema.NullOr(Schema.String),
});

// Signed by the environment's key: "tell my linked user this", for the relay to send wherever the
// user connected, such as a Slack channel. The text is the environment's, and untrusted there.
// `owner` and `cloudUserId` as in a recovery proof.
export const NotifyProofPayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  cloudUserId: Schema.String,
  owner: Schema.optionalKey(Owner),
  alert: Schema.Struct({
    kind: Schema.String.check(Schema.isMaxLength(40)),
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
  }),
}).check(cloudUserIsOwner);
export type NotifyProofPayload = typeof NotifyProofPayload.Type;

// Signed by the relay, POSTed to `/api/connect/revoke` as a SignedRequest: "end the sessions
// member `sub` holds through `owner`", after Clerk says they left the organization or changed role.
// The machine ends only sessions whose mint request's `iat` is at or before `changedAt`, when the
// relay learned of the change, so both times are the relay's clock and a late or repeated revoke
// can't end a session minted after it with the new role. It can only remove sessions.
// Short-lived, and its `jti` is used once.
export const RevokeProofPayload = Schema.Struct({
  ...Registered,
  environmentId: Schema.String,
  owner: OrgOwner,
  // Seconds since the epoch, like `iat`, and never after it.
  changedAt: Schema.Int,
}).check(Schema.makeFilter((claims: { readonly changedAt: number; readonly iat: number }) => claims.changedAt <= claims.iat, { expected: "changedAt at or before iat" }));
export type RevokeProofPayload = typeof RevokeProofPayload.Type;
// How many sessions the machine ended.
export const RevokeResponse = Schema.Struct({ revoked: Schema.Int });

// POST /v1/environments/:id/unlink, with a Clerk token: the relay removes a link without the
// machine, for an admin of the organization `owner`, or for the person's own link when it's absent.
// The machine learns from LINK_REMOVED on its next signed call.
export const RemoveLinkRequest = Schema.Struct({ owner: Schema.optionalKey(OrgOwner) });

// Where a user's alerts go beyond the app, as the relay tells them. Never the destination's secret.
export const AlertDestinations = Schema.Struct({
  slack: Schema.NullOr(Schema.Struct({ team: Schema.String, channel: Schema.String, connectedAt: Schema.String })),
});
export type AlertDestinations = typeof AlertDestinations.Type;
