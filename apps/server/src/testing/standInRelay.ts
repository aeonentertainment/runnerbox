import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { boundedLifetime, generateSigningKeyPair, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { environmentAudience, type GitHubEvent, type GitHubEventPayload, GitHubPassProofPayload, GitHubPassRequest, GitHubSubscribeProofPayload, GitHubSubscribeRequest, RELAY_GITHUB_TYP, type RelayGitHubApp } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { TEST_APP } from "./githubSession.ts";

// A stand-in for the Connect relay's GitHub routes, from the same contracts and checks as
// infra/relay. `/v1/config` offers `script.app`. `/v1/github/subscriptions` and `/v1/github/pass`
// take a proof only as the relay's linkedProof.ts does: signed by the linked environment's key for
// the linked user, at most 120 seconds, used once. Every environment linked to it stays linked, so
// two machines can share it; events go to the last one linked. A pass is a token of the stand-in's own, good for
// an hour. `sign` and `deliver` send an event as githubForward.ts does. It also answers GitHub's
// `/user/installations` with `script.installations`, a page at a time, so a test can point the
// server's GitHub here.
// `linkTo` leaves a state directory linked to it, as `runnerbox link` would.

export const RELAY_ISSUER = "https://relay.example.com";
export const LINKED_USER = "user_example";
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const decodeRequest = Schema.decodeUnknownSync(GitHubSubscribeRequest);
const decodeProof = Schema.decodeUnknownSync(GitHubSubscribeProofPayload);
const decodePassRequest = Schema.decodeUnknownSync(GitHubPassRequest);
const decodePassProof = Schema.decodeUnknownSync(GitHubPassProofPayload);
const claimsOf = (proof: string): unknown => JSON.parse(Buffer.from(proof.split(".")[1] ?? "", "base64url").toString());

export async function startStandInRelay() {
  const keys = await generateSigningKeyPair();
  const environment = { environmentId: "" };
  // Each linked environment's public key, by its ID.
  const linkedKeys = new Map<string, string>();
  const script: {
    app: RelayGitHubApp | null;
    // Answers subscriptions with this status and error instead.
    refuse: { readonly status: number; readonly error: string } | null;
    // Answers subscriptions with a redirect here instead.
    redirectTo: string | null;
    // Never answers subscriptions, as a relay that hangs.
    hang: boolean;
    // Repositories whose subscription is refused, as for a user without push access.
    noPush: ReadonlyArray<string>;
    // The App's installations the user can see, as GitHub lists them.
    installations: ReadonlyArray<{ readonly id: number; readonly account: string }>;
    // Installations whose runner subscription is refused, as for a user who isn't their org's admin.
    notAdmin: ReadonlyArray<number>;
    // Installations whose runner subscription fails, as when the relay limits the machine.
    limited: ReadonlyArray<number>;
    // Answers passes with this status and error instead.
    refusePass: { readonly status: number; readonly error: string } | null;
    // Added to every pass's answer, such as padding that makes it too large to read.
    passExtra: Record<string, unknown>;
    // The relay's clock, which a test on a fake clock moves along with its own.
    now: () => number;
  } = { app: { slug: TEST_APP.slug, events: true, pass: false }, refuse: null, redirectTo: null, hang: false, noPush: [], installations: [], notAdmin: [], limited: [], refusePass: null, passExtra: {}, now: () => Date.now() };
  // Every request, as "METHOD /path", and every body, to look for a token where it shouldn't be.
  const asked: string[] = [];
  const bodies: string[] = [];
  const subscribed: Array<{ readonly githubToken: string; readonly repositories: ReadonlyArray<string> }> = [];
  // Every runner subscription taken or refused, by installation.
  const runnersAsked: Array<{ readonly githubToken: string; readonly installationId: number }> = [];
  // Every pass given, with the GitHub token it was asked with.
  const passes: Array<{ readonly githubToken: string; readonly repository: string; readonly token: string }> = [];
  const used = new Set<string>();
  // Hung subscription requests the caller gave up on.
  const hung = { closed: 0 };

  // Whether `proof` is the linked environment's, of this `typ`, current and not used before; it's used up.
  const proven = async (proof: string, unverified: { readonly cloudUserId: string; readonly environmentId: string; readonly sub: string; readonly jti: string; readonly iat: number; readonly exp: number }, typ: string) => {
    const publicKey = unverified.cloudUserId === LINKED_USER ? linkedKeys.get(unverified.environmentId) : undefined;
    const verified = publicKey !== undefined ? await verifyJwt({ publicKey, token: proof, typ, issuer: environmentAudience(unverified.environmentId), audience: RELAY_ISSUER, now: script.now() }).catch(() => null) : null;
    if (!verified || unverified.sub !== unverified.environmentId || !boundedLifetime(unverified, script.now(), 120)) return "proof_invalid";
    if (used.has(unverified.jti)) return "replayed";
    used.add(unverified.jti);
    return null;
  };

  const subscribe = async (body: string) => {
    const { proof, githubToken } = decodeRequest(JSON.parse(body));
    const unverified = decodeProof(claimsOf(proof));
    const invalid = await proven(proof, unverified, RELAY_GITHUB_TYP.subscribe);
    if (invalid !== null) return { status: 400, body: { error: invalid === "replayed" ? invalid : "subscribe_proof_invalid" } };
    const expiresAt = new Date(script.now() + DAY_MS).toISOString();
    if (unverified.topic._tag === "runners") {
      const { installationId } = unverified.topic;
      runnersAsked.push({ githubToken, installationId });
      const installation = script.installations.find((each) => each.id === installationId);
      if (installation === undefined) return { status: 404, body: { error: "installation_not_found" } };
      if (script.notAdmin.includes(installationId)) return { status: 403, body: { error: "not_admin" } };
      if (script.limited.includes(installationId)) return { status: 429, body: { error: "rate_limited" } };
      return { status: 200, body: { _tag: "runners", installationId, account: installation.account, accountType: "Organization", expiresAt } };
    }
    const { repositories } = unverified.topic;
    subscribed.push({ githubToken, repositories });
    const pushable = repositories.filter((repository) => !script.noPush.includes(repository));
    const refused = repositories.filter((repository) => script.noPush.includes(repository)).map((repository) => ({ repository, reason: "no_push_access" }));
    return { status: 200, body: { _tag: "pullRequests", subscribed: pushable.map((repository) => ({ repository, expiresAt })), refused } };
  };

  const pass = async (body: string) => {
    const { proof, githubToken } = decodePassRequest(JSON.parse(body));
    const unverified = decodePassProof(claimsOf(proof));
    const invalid = await proven(proof, unverified, RELAY_GITHUB_TYP.pass);
    if (invalid !== null) return { status: 400, body: { error: invalid === "replayed" ? invalid : "pass_proof_invalid" } };
    if (script.refusePass !== null) return { status: script.refusePass.status, body: { error: script.refusePass.error } };
    const token = `not-a-real-pass-${randomUUID()}`;
    passes.push({ githubToken, repository: unverified.repository, token });
    return { status: 200, body: { repository: unverified.repository, token, expiresAt: new Date(script.now() + HOUR_MS).toISOString(), ...script.passExtra } };
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const body = Buffer.concat(chunks).toString();
      asked.push(`${request.method} ${request.url}`);
      bodies.push(body);
      const answer = (status: number, value: unknown, headers: Record<string, string> = {}) => {
        response.writeHead(status, { "content-type": "application/json", ...headers });
        response.end(JSON.stringify(value));
      };
      if (request.method === "GET" && request.url === "/v1/config") {
        return answer(200, { relayIssuer: RELAY_ISSUER, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", ...(script.app ? { githubApp: script.app } : {}) });
      }
      if (request.method === "POST" && request.url === "/v1/github/subscriptions") {
        if (script.hang) return void response.on("close", () => void (hung.closed += 1));
        if (script.redirectTo !== null) return answer(307, {}, { location: script.redirectTo });
        if (script.refuse !== null) return answer(script.refuse.status, { error: script.refuse.error });
        const result = await subscribe(body).catch(() => ({ status: 400, body: { error: "invalid_request" } }));
        return answer(result.status, result.body);
      }
      if (request.method === "GET" && request.url?.startsWith("/user/installations?")) {
        const query = new URL(request.url, "http://localhost").searchParams;
        const perPage = Number(query.get("per_page") ?? 30);
        const start = (Number(query.get("page") ?? 1) - 1) * perPage;
        const page = script.installations.slice(start, start + perPage);
        return answer(200, { total_count: script.installations.length, installations: page.map(({ id, account }) => ({ id, account: { login: account } })) });
      }
      if (request.method === "POST" && request.url === "/v1/github/pass") {
        const result = await pass(body).catch(() => ({ status: 400, body: { error: "invalid_request" } }));
        return answer(result.status, result.body);
      }
      answer(404, { error: "not_found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

  return {
    url,
    script,
    asked,
    bodies,
    subscribed,
    runnersAsked,
    passes,
    hung,
    // Leaves `stateDir` linked to this relay, with an environment key made here, so the relay
    // knows it before the server starts. `relayChecksGitHubAccess` is the owner's consent.
    linkTo: async (stateDir: string, consent: { readonly relayChecksGitHubAccess?: boolean } = {}) => {
      const serverDir = join(stateDir, ".server");
      const pair = await generateSigningKeyPair();
      environment.environmentId = randomUUID();
      linkedKeys.set(environment.environmentId, pair.publicKey);
      await mkdir(serverDir, { recursive: true, mode: 0o700 });
      await writeFile(join(serverDir, "environment-id"), `${environment.environmentId}\n`, { mode: 0o600 });
      await writeFile(join(serverDir, "environment-key.json"), JSON.stringify(pair), { mode: 0o600 });
      const link = { relayUrl: url, relayIssuer: RELAY_ISSUER, relayPublicKey: keys.publicKey, cloudUserId: LINKED_USER, httpBaseUrl: "https://example.connect.example.com", tunnelId: "example-tunnel", connectorToken: "not-a-real-connector-token", tunnelPort: 1, linkedAt: new Date().toISOString(), ...consent };
      await writeFile(join(serverDir, "connect.json"), JSON.stringify(link), { mode: 0o600 });
      return environment.environmentId;
    },
    // An event as the relay signs it for the linked environment; `claims` and `options` change it.
    sign: (event: GitHubEvent, claims: Partial<GitHubEventPayload> = {}, options: { readonly privateKey?: string; readonly typ?: string } = {}) => {
      const iat = Math.floor(Date.now() / 1000);
      const payload: GitHubEventPayload = { iss: RELAY_ISSUER, aud: environmentAudience(environment.environmentId), sub: LINKED_USER, jti: randomUUID(), iat, exp: iat + 60, environmentId: environment.environmentId, event, ...claims };
      return signJwt({ privateKey: options.privateKey ?? keys.privateKey, typ: options.typ ?? RELAY_GITHUB_TYP.event, payload });
    },
    // Posts a signed event to `/api/github/events` at `baseUrl`, as the relay forwards one.
    deliver: (baseUrl: string, event: string, headers: Record<string, string> = {}) =>
      fetch(new URL("/api/github/events", baseUrl), { method: "POST", redirect: "manual", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ event }) }),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
