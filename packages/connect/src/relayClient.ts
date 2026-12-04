import { AlertDestinations, ConnectResponse, LinkChallengeResponse, LinkedEnvironment, LinkResponse, type Owner, OwnerParam, OwnersResponse, RecoveryResponse, RelayConfig, ReplaceResponse, StatusResponse } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";

// Calls a Runnerbox Connect relay. Every call that acts for a user carries their Clerk token;
// unlinking is signed by the environment's own key instead, so a headless machine can leave
// without signing in again. A call given no owner sends exactly what it did before owners, which
// every relay reads as the signed-in user's own link; a relay older than owners ignores one given.

export class RelayError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`The relay refused the request: ${code} (${status}).`);
    this.status = status;
    this.code = code;
  }
}

async function call<S extends Schema.Top & { readonly DecodingServices: never }>(
  relayUrl: string,
  path: string,
  schema: S,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<S["Type"]> {
  const response = await fetch(new URL(path, relayUrl), {
    method: init.method ?? "GET",
    redirect: "manual",
    headers: {
      accept: "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : "request_failed";
    throw new RelayError(response.status, code);
  }
  return Schema.decodeUnknownSync(schema)(body);
}

const encodeOwnerParam = Schema.encodeSync(OwnerParam);
const withOwner = (owner: Owner | undefined) => (owner === undefined ? {} : { owner });
const environmentPath = (environmentId: string, action: "connect" | "status") => `/v1/environments/${encodeURIComponent(environmentId)}/${action}`;
const ownerQuery = (owner: Owner | undefined) => (owner === undefined ? "" : `?owner=${encodeURIComponent(encodeOwnerParam(owner))}`);

export const relayClient = (relayUrl: string) => ({
  config: () => call(relayUrl, "/v1/config", RelayConfig),
  // Everyone the user can link a machine to or reach one of. A relay older than owners answers 404.
  owners: (token: string) => call(relayUrl, "/v1/owners", OwnersResponse, { token }),
  linkChallenge: (token: string, owner?: Owner) =>
    call(relayUrl, "/v1/link/challenge", LinkChallengeResponse, { method: "POST", token, ...(owner === undefined ? {} : { body: withOwner(owner) }) }),
  link: (token: string, proof: string) => call(relayUrl, "/v1/link", LinkResponse, { method: "POST", token, body: { proof } }),
  registerRecovery: (proof: string) => call(relayUrl, "/v1/recovery/register", RecoveryResponse, { method: "POST", body: { proof } }),
  replaceTunnel: (proof: string) => call(relayUrl, "/v1/recovery/replace", ReplaceResponse, { method: "POST", body: { proof } }),
  unlink: (proof: string) => call(relayUrl, "/v1/unlink", Schema.Struct({ ok: Schema.Boolean }), { method: "POST", body: { proof } }),
  environments: (token: string) => call(relayUrl, "/v1/environments", Schema.Array(LinkedEnvironment), { token }),
  alertDestinations: (token: string) => call(relayUrl, "/v1/alerts/destinations", AlertDestinations, { token }),
  connectSlack: (token: string) => call(relayUrl, "/v1/alerts/slack/connect", Schema.Struct({ url: Schema.String }), { method: "POST", token }),
  disconnectSlack: (token: string) => call(relayUrl, "/v1/alerts/slack", Schema.Struct({ ok: Schema.Boolean }), { method: "DELETE", token }),
  // Signed by the environment's key, like unlinking, so a headless machine sends its own alerts.
  notify: (proof: string) => call(relayUrl, "/v1/alerts/notify", Schema.Struct({ sent: Schema.Boolean, reason: Schema.optionalKey(Schema.String) }), { method: "POST", body: { proof } }),
  connect: (token: string, environmentId: string, clientProofKeyThumbprint: string, owner?: Owner) =>
    call(relayUrl, environmentPath(environmentId, "connect"), ConnectResponse, { method: "POST", token, body: { clientProofKeyThumbprint, ...withOwner(owner) } }),
  status: (token: string, environmentId: string, owner?: Owner) => call(relayUrl, `${environmentPath(environmentId, "status")}${ownerQuery(owner)}`, StatusResponse, { token }),
});

export type RelayClient = ReturnType<typeof relayClient>;
