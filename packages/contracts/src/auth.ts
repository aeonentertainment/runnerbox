import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import type { ConnectRole } from "./connectOwner.ts";

// What a session may do. Reading history and runners is separate from managing who has access,
// from running agent turns, from starting a container the agent can run commands in, from
// approving a change to how an install's runners run, and from changing review settings and memory.
export const AuthScope = Schema.Literals(["history:read", "runners:read", "access:write", "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"]);
export type AuthScope = typeof AuthScope.Type;

export const ALL_SCOPES: ReadonlyArray<AuthScope> = ["history:read", "runners:read", "access:write", "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"];
// What an outside agent and a Connect member get: everything it can read, nothing that changes
// access or spends the environment's Claude subscription.
export const MCP_SCOPES: ReadonlyArray<AuthScope> = ["history:read", "runners:read"];
// What a Connect session gets for its role, from the machine's own table, never from the relay. An
// admin also changes review settings and memory; the admin set is the most any Connect session holds.
export const CONNECT_ROLE_SCOPES: Readonly<Record<ConnectRole, ReadonlyArray<AuthScope>>> = { member: MCP_SCOPES, admin: [...MCP_SCOPES, "reviews:configure"] };
// A client session paired by address or SSH with `access:write` holds these too, whatever it was
// paired with: they were added after such sessions were given everything the server offered.
export const WIDENED_BY_ACCESS_WRITE: ReadonlyArray<AuthScope> = ["threads:operate", "threads:reproduce", "changes:approve", "reviews:configure"];

// A scope as a peer or a file may name it, including ones a newer build added.
export const ScopeName = Schema.String.check(Schema.isMaxLength(64));
const isAuthScope = Schema.is(AuthScope);
// A scope this build doesn't know grants nothing here, so it's dropped rather than failing the
// whole read: a newer server's answer, or a file it wrote, still reads on an older build.
export const knownScopes = (scopes: ReadonlyArray<string>): ReadonlyArray<AuthScope> => scopes.filter(isAuthScope);
// What a client session holds, read from the scopes it was paired with: one paired with a code,
// by address or SSH, with `access:write` also holds every scope added since. A Connect session gets
// nothing extra. The server grants by this, and a client reads a server too old to say by it.
export const heldScopes = (paired: ReadonlyArray<string>, viaConnect: boolean): ReadonlyArray<AuthScope> => {
  const scopes = knownScopes(paired);
  return !viaConnect && scopes.includes("access:write") ? [...scopes, ...WIDENED_BY_ACCESS_WRITE.filter((scope) => !scopes.includes(scope))] : scopes;
};
// Every scope list read from the wire or from a client's file reads through this.
export const AuthScopes = Schema.Array(ScopeName)
  .check(Schema.isMaxLength(32))
  .pipe(Schema.decodeTo(Schema.Array(AuthScope), SchemaTransformation.transform<ReadonlyArray<AuthScope>, ReadonlyArray<string>>({ decode: knownScopes, encode: (scopes) => scopes })));

// `client` sessions open the RPC socket. `mcp` sessions only reach `/mcp`, so a token pasted
// into an agent's config can't be used as an app login.
export const SessionAudience = Schema.Literals(["client", "mcp"]);
export type SessionAudience = typeof SessionAudience.Type;

export class AuthorizationError extends Schema.TaggedError<AuthorizationError>()("AuthorizationError", {
  // A string, so a client older than the scope still reads the refusal.
  requiredScope: ScopeName,
}) {
  override get message() {
    return `This session is missing the ${this.requiredScope} scope.`;
  }
}

export const PairRequest = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(128)),
  label: Schema.String.check(Schema.isMaxLength(80)),
});

export const PairResponse = Schema.Struct({
  environmentId: Schema.String,
  token: Schema.String,
  scopes: AuthScopes,
  // True when the session is bound to the key that signed the request's DPoP proof, so the token
  // works only with a proof from that key. Older servers never bind a code-paired session.
  proofBound: Schema.optional(Schema.Boolean),
});
export type PairResponse = typeof PairResponse.Type;

// `scopes` is what the session holds now, widening included, so a client shows what the server
// will allow. Older servers don't send it.
export const WsTicketResponse = Schema.Struct({ ticket: Schema.String, expiresAt: Schema.String, scopes: Schema.optional(AuthScopes) });

// The longest a real origin can be: `https://`, a 253-character host and `:65535`, with room to
// spare. A longer one is shown as `unknown`, never cut, since a cut could hide the real host.
export const ORIGIN_MAX_LENGTH = 270;

// A session as the access list shows it. Never carries the token, which only the pairing
// response returns.
export const SessionSummary = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  audience: SessionAudience,
  scopes: AuthScopes,
  createdAt: Schema.String,
  lastSeenAt: Schema.NullOr(Schema.String),
  current: Schema.Boolean,
  // The web page a browser paired this session from, as its Origin named it: scheme, host and port,
  // in full, or `unknown`. Caller-supplied, so shown only as text. Absent for the desktop app, the
  // CLI and older servers.
  origin: Schema.optional(Schema.String.check(Schema.isMaxLength(ORIGIN_MAX_LENGTH))),
});
export type SessionSummary = typeof SessionSummary.Type;

export const PairingCode = Schema.Struct({ code: Schema.String, scopes: AuthScopes, expiresAt: Schema.String });
export type PairingCode = typeof PairingCode.Type;
