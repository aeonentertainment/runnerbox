import { AlertDestinations, ConnectResponse, GitHubPassResponse, GitHubSubscribeResponse, LinkChallengeResponse, LinkedEnvironments, LinkResponse, LinkUsage, ORGANIZATIONS_HEADER, type OrgOwner, OwnersResponse, RecoveryResponse, RelayConfig, RelayGitHubDiscovery, ReplaceResponse, StatusResponse } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { REFUSAL_HINTS } from "./refusalHints.ts";

// Calls a Runnerbox Connect relay. Every call that acts for a user carries their Clerk token;
// unlinking is signed by the environment's own key instead, so a headless machine can leave
// without signing in again. A call given no organization sends exactly what it did before owners,
// which every relay reads as the signed-in user's own link; a relay older than owners ignores one.

// `body` is the refusal as the relay sent it, for a caller that reads more than its code.
export class RelayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, code: string, body: unknown = undefined) {
    const hint = REFUSAL_HINTS.get(code);
    super(`The relay refused the request: ${code} (${status}).${hint ? ` ${hint}` : ""}`);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

// The relay's code for a refusal, also from one that crossed the desktop app's IPC, which keeps
// only an error's message, with any hint after it.
export function refusalCode(error: unknown) {
  if (error instanceof RelayError) return error.code;
  return error instanceof Error ? (/^The relay refused the request: ([\w-]+) \(\d{3}\)\.(?: |$)/.exec(error.message)?.[1] ?? null) : null;
}

type Init = { method?: string; token?: string; body?: unknown; signal?: AbortSignal; maxBytes?: number };

// The answer as JSON, refused past `maxBytes` without reading the rest, so a relay can't hand back
// more than the caller will ever hold. An answer that isn't JSON reads as `{}`, as with `json()`.
async function boundedJson(response: Response, maxBytes: number): Promise<unknown> {
  if (response.body === null) return {};
  const reader = response.body.getReader();
  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let size = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    size += read.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new RelayError(response.status, "answer_too_large");
    }
    chunks.push(read.value);
  }
  const text = await new Blob(chunks).text();
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

async function exchange<S extends Schema.Top & { readonly DecodingServices: never }>(relayUrl: string, path: string, schema: S, init: Init = {}) {
  const response = await fetch(new URL(path, relayUrl), {
    method: init.method ?? "GET",
    redirect: "manual",
    headers: {
      accept: "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });
  const body: unknown = init.maxBytes === undefined ? await response.json().catch(() => ({})) : await boundedJson(response, init.maxBytes);
  if (!response.ok) {
    // The code ends up in messages people read, so only a short lowercase word is kept.
    const code = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" && /^[a-z0-9_]{1,64}$/.test(body.error) ? body.error : "request_failed";
    throw new RelayError(response.status, code, body);
  }
  const value: S["Type"] = Schema.decodeUnknownSync(schema)(body);
  return { value, headers: response.headers };
}

const call = async <S extends Schema.Top & { readonly DecodingServices: never }>(relayUrl: string, path: string, schema: S, init: Init = {}) =>
  (await exchange(relayUrl, path, schema, init)).value;

const withOwner = (owner: OrgOwner | undefined) => (owner === undefined ? {} : { owner });
const environmentPath = (environmentId: string, action: "connect" | "status" | "unlink") => `/v1/environments/${encodeURIComponent(environmentId)}/${action}`;
const orgQuery = (owner: OrgOwner | undefined) => (owner === undefined ? "" : `?org=${encodeURIComponent(owner.id)}`);

// How long and how large the relay's config may be: every client reads it before anything else,
// so a relay that hangs or answers without end mustn't stall or swamp the caller.
const CONFIG_TIMEOUT_MS = 10_000;
const CONFIG_MAX_BYTES = 16 * 1024;

export const relayClient = (relayUrl: string) => ({
  // Fails with a `TimeoutError` once `timeoutMs` passes without the whole answer.
  config: (timeoutMs = CONFIG_TIMEOUT_MS) => call(relayUrl, "/v1/config", RelayConfig, { signal: AbortSignal.timeout(timeoutMs), maxBytes: CONFIG_MAX_BYTES }),
  // Everyone the user can link a machine to or reach one of. A relay older than owners answers 404.
  owners: (token: string) => call(relayUrl, "/v1/owners", OwnersResponse, { token }),
  linkChallenge: (token: string, owner?: OrgOwner) =>
    call(relayUrl, "/v1/link/challenge", LinkChallengeResponse, { method: "POST", token, ...(owner === undefined ? {} : { body: withOwner(owner) }) }),
  link: (token: string, proof: string) => call(relayUrl, "/v1/link", LinkResponse, { method: "POST", token, body: { proof } }),
  registerRecovery: (proof: string) => call(relayUrl, "/v1/recovery/register", RecoveryResponse, { method: "POST", body: { proof } }),
  replaceTunnel: (proof: string) => call(relayUrl, "/v1/recovery/replace", ReplaceResponse, { method: "POST", body: { proof } }),
  unlink: (proof: string) => call(relayUrl, "/v1/unlink", Schema.Struct({ ok: Schema.Boolean }), { method: "POST", body: { proof } }),
  environments: (token: string) => call(relayUrl, "/v1/environments", LinkedEnvironments, { token }),
  // The same list, with whether it lacks the user's organizations' machines: a relay that couldn't
  // read their organizations just then lists only their own, and says so.
  linked: async (token: string) => {
    const { value, headers } = await exchange(relayUrl, "/v1/environments", LinkedEnvironments, { token });
    return { environments: value, organizationsUnavailable: headers.get(ORGANIZATIONS_HEADER) === "unavailable" };
  },
  // How many links the person's own account, or `owner`, holds and its cap, or null from a relay
  // older than this, which answers 404: the caller shows no meter rather than an error.
  linkUsage: (token: string, owner?: OrgOwner) =>
    call(relayUrl, `/v1/link-usage${orgQuery(owner)}`, LinkUsage, { token }).catch((error: unknown) => {
      if (error instanceof RelayError && error.status === 404) return null;
      throw error;
    }),
  // Any member reads an organization's destinations; connecting or removing its Slack takes an admin.
  alertDestinations: (token: string, owner?: OrgOwner) => call(relayUrl, `/v1/alerts/destinations${orgQuery(owner)}`, AlertDestinations, { token }),
  connectSlack: (token: string, owner?: OrgOwner) =>
    call(relayUrl, `/v1/alerts/slack/connect${orgQuery(owner)}`, Schema.Struct({ url: Schema.String }), { method: "POST", token }),
  disconnectSlack: (token: string, owner?: OrgOwner) => call(relayUrl, `/v1/alerts/slack${orgQuery(owner)}`, Schema.Struct({ ok: Schema.Boolean }), { method: "DELETE", token }),
  // Signed by the environment's key, like unlinking, so a headless machine sends its own alerts.
  notify: (proof: string) => call(relayUrl, "/v1/alerts/notify", Schema.Struct({ sent: Schema.Boolean, reason: Schema.optionalKey(Schema.String) }), { method: "POST", body: { proof } }),
  // Which GitHub App the relay serves, if any, from the same config clients read, up to 16 KB.
  githubApp: (signal: AbortSignal) => call(relayUrl, "/v1/config", RelayGitHubDiscovery, { signal, maxBytes: CONFIG_MAX_BYTES }),
  // Signed by the environment's key, and carrying the user's GitHub token, which the relay checks
  // at GitHub in this one request and drops.
  githubSubscribe: (proof: string, githubToken: string, signal: AbortSignal) =>
    call(relayUrl, "/v1/github/subscriptions", GitHubSubscribeResponse, { method: "POST", body: { proof, githubToken }, signal }),
  // A bot pass for one repository, asked the same way as a subscription. The answer holds an
  // installation token, which the caller keeps in memory only, and is read up to 16 KB.
  githubPass: (proof: string, githubToken: string, signal: AbortSignal) => call(relayUrl, "/v1/github/pass", GitHubPassResponse, { method: "POST", body: { proof, githubToken }, signal, maxBytes: 16 * 1024 }),
  connect: (token: string, environmentId: string, clientProofKeyThumbprint: string, owner?: OrgOwner) =>
    call(relayUrl, environmentPath(environmentId, "connect"), ConnectResponse, { method: "POST", token, body: { clientProofKeyThumbprint, ...withOwner(owner) } }),
  // Unlinks a machine without its key, for an organization's admin or the person whose own link it
  // is. A relay older than this answers 404.
  removeLink: (token: string, environmentId: string, owner?: OrgOwner) =>
    call(relayUrl, environmentPath(environmentId, "unlink"), Schema.Struct({ ok: Schema.Boolean }), { method: "POST", token, body: withOwner(owner) }),
  status: (token: string, environmentId: string, owner?: OrgOwner) => call(relayUrl, `${environmentPath(environmentId, "status")}${orgQuery(owner)}`, StatusResponse, { token }),
});

export type RelayClient = ReturnType<typeof relayClient>;
