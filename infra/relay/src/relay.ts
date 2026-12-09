import { boundedLifetime, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import {
  CONNECT_TYP,
  ConnectRequest,
  type ConnectRole,
  environmentAudience,
  HealthResponse,
  HealthResponsePayload,
  LinkChallengeRequest,
  LinkProofPayload,
  FREE_LINK_CEILING_REACHED,
  LINK_LIMIT_REACHED,
  LinkLimitAnswer,
  OrgOwner,
  RecoveryProofPayload,
  MintResponse,
  MintResponsePayload,
  ORGANIZATIONS_HEADER,
  SignedRequest,
  StatusQuery,
  RemoveLinkRequest,
  UnlinkProofPayload,
} from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { decodeJwt } from "jose";
import { alertRoutes, dropSlackDestination, type SlackConfig } from "./alerts.ts";
import { type ClerkWebhookConfig, clerkWebhookRoutes } from "./clerkWebhook.ts";
import type { GitHubAppConfig } from "./githubConfig.ts";
import { githubEventRoutes } from "./githubEvents.ts";
import type { DeliveryCounts } from "./githubForward.ts";
import { githubPassRoutes } from "./githubPass.ts";
import { isBrowserRoute } from "./browserRoutes.ts";
import { corsFor } from "./cors.ts";
import { json, Refusal } from "./http.ts";
import type { IdentityVerifier } from "./identity.ts";
import { linkTotals } from "./freeLinkCeiling.ts";
import { type PlanCaps, linkCaps } from "./linkCaps.ts";
import type { Memberships } from "./membership.ts";
import { grantFits } from "./mintGrant.ts";
import { ownerAccess } from "./ownerAccess.ts";
import { type CleanupMode, sweepIdleTunnels } from "./reaper.ts";
import { provisionAllocation } from "./provisioning.ts";
import { refuseIfRemoved } from "./removedLink.ts";
import { releaseAllocation, retryTeardowns, unlinkAndRelease } from "./teardown.ts";
import type { Allocation, Link, RelayStore } from "./store.ts";
import type { Provisioned, TunnelProvider } from "./tunnels.ts";
import type { WebAppConfig } from "./webApp.ts";

// The Runnerbox Connect relay. It knows who a user is (Clerk), which organizations they belong to
// (Clerk again, asked each time), which environments each owner linked, and the tunnel each one
// has. It asks an environment to mint a one-time credential bound to a client's key and checks
// the environment's signed answer. It never sees an environment session
// and never carries app traffic: clients talk to the environment's own hostname.

export type RelayConfig = {
  issuer: string;
  signingPrivateKey: string;
  signingPublicKey: string;
  clerkFrontendApi: string;
  cliClientId: string;
  desktopClientId: string;
  tunnelBaseDomain: string;
  // Off only in tests, where the fake tunnel answers on plain HTTP.
  requireHttps: boolean;
  // Idle-tunnel reclaim. See reaper.ts.
  cleanupMode: CleanupMode;
};

export type RelayDeps = {
  config: RelayConfig;
  // Unset until the relay's owner creates the Slack app; the Slack routes then answer 404.
  slack?: SlackConfig | undefined;
  // Unset until the relay's owner sets up a GitHub App; the GitHub routes then answer 404.
  github?: GitHubAppConfig | undefined;
  // Unset unless the relay's owner runs the hosted web app; `/v1/config` then names no web sign-in.
  webApp?: WebAppConfig | undefined;
  // Unset unless the relay holds Clerk's secret key; every link is then a person's own, and a
  // request naming an organization is refused.
  memberships?: Memberships | undefined;
  // Unset unless the relay holds Clerk's secret key and the webhook's signing secret; the webhook
  // route then answers 404.
  clerkWebhook?: ClerkWebhookConfig | undefined;
  // Unset unless the operator names paid plans; every owner then has the free cap. See linkCaps.ts.
  plans?: PlanCaps | undefined;
  // Unset unless the operator sets FREE_LINK_CEILING; the total is then unbounded. See freeLinkCeiling.ts.
  freeLinkCeiling?: number | undefined;
  // Unset unless the operator sets PLANS_URL; `/v1/config` then names no plan page. See plansUrl.ts.
  plansUrl?: string | undefined;
  // Work that outlives the response, such as forwarding an event. The Worker hands it to waitUntil.
  background?: (task: Promise<DeliveryCounts>) => void;
  store: RelayStore;
  identity: IdentityVerifier;
  tunnels: TunnelProvider;
  now: () => number;
  fetch: typeof fetch;
};

const CHALLENGE_TYP = "rbx-relay-challenge+jwt";
const PROOF_SECONDS = 120;
const ENVIRONMENT_TIMEOUT_MS = 10_000;
// Links an owner may make in a day, counting re-links. A person sets up a machine a few times at
// most, even while fixing one; 20 is several times the link cap, and still bounds a loop of linking
// and removing. The day is a fixed window, so a burst across midnight UTC can reach 40. Only links
// that got their tunnel stay counted.
export const LINKS_PER_OWNER_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60_000;
// Links that reached Cloudflare and didn't get a tunnel have their own limit, so a link failing in
// a loop can't spend API calls either. Someone retrying by hand tries a few times in a few minutes;
// 10 in 10 minutes never stops that, and holds a loop to about one attempt a minute per owner.
export const LINK_FAILURES_PER_WINDOW = 10;
const LINK_FAILURE_WINDOW_MS = 10 * 60_000;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const decodeLinkProof = Schema.decodeUnknownSync(LinkProofPayload);
const decodeUnlinkProof = Schema.decodeUnknownSync(UnlinkProofPayload);
const decodeRecoveryProof = Schema.decodeUnknownSync(RecoveryProofPayload);
const decodeSigned = Schema.decodeUnknownSync(SignedRequest);
const decodeConnect = Schema.decodeUnknownSync(ConnectRequest);
const decodeRemoveLink = Schema.decodeUnknownSync(RemoveLinkRequest);
// A revoke the relay pushes on its own waits less than a client's request.
const PUSH_TIMEOUT_MS = 5_000;
const decodeChallengeRequest = Schema.decodeUnknownSync(LinkChallengeRequest);
const decodeOrgOwner = Schema.decodeUnknownSync(OrgOwner);
// `?org=<id>`, as a status check and the Slack routes name an organization.
const decodeOrgQuery = Schema.decodeUnknownSync(StatusQuery);
const decodeMintResponse = Schema.decodeUnknownSync(MintResponse);
const decodeMintResponsePayload = Schema.decodeUnknownSync(MintResponsePayload);
const decodeHealthResponse = Schema.decodeUnknownSync(HealthResponse);
const decodeHealthResponsePayload = Schema.decodeUnknownSync(HealthResponsePayload);
const encodeLinkLimit = Schema.encodeSync(LinkLimitAnswer);

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createRelay(deps: RelayDeps) {
  const { config, store, identity, tunnels, now } = deps;
  const seconds = () => Math.floor(now() / 1000);
  const issuer = config.issuer.replace(/\/+$/, "");

  const sign = (typ: string, payload: Record<string, unknown>) => signJwt({ privateKey: config.signingPrivateKey, typ, payload });
  const access = ownerAccess({ memberships: deps.memberships, store });
  const caps = linkCaps({ store, plans: deps.plans, freeLinkCeiling: deps.freeLinkCeiling });
  const teardown = { store, tunnels };

  // A browser sign-in counts only on the routes the hosted web app calls; see browserRoutes.ts.
  async function userOf(request: Request) {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const user = token ? await identity.verify(token) : null;
    if (!user) throw new Refusal(401, "not_signed_in");
    if (user.via === "browser" && !isBrowserRoute(request.method, new URL(request.url).pathname)) throw new Refusal(403, "browser_sign_in_not_allowed");
    return user.userId;
  }

  async function body(request: Request) {
    try {
      return (await request.json()) as unknown;
    } catch {
      throw new Refusal(400, "invalid_request");
    }
  }

  // A body a client may leave out, as it does a link challenge for its own link.
  async function optionalBody(request: Request) {
    const text = await request.text();
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Refusal(400, "invalid_request");
    }
  }

  const orgOf = (request: Request) => {
    const { org } = decodeOrgQuery(Object.fromEntries(new URL(request.url).searchParams));
    return org === undefined ? undefined : ({ kind: "org", id: org } as const);
  };

  // The owner a Slack route acts for, and so whose destination it reads or changes.
  async function ownerOf(request: Request, need: ConnectRole) {
    const userId = await userOf(request);
    return { userId, ownerId: (await access.resolve(userId, orgOf(request), need)).owner.id };
  }

  // Asks the environment, at the address the relay itself allocated, and refuses a redirect: a
  // health or mint request must never be bounced to some other host.
  async function askEnvironment(link: Link, path: string, proof: string, timeoutMs = ENVIRONMENT_TIMEOUT_MS) {
    const response = await deps
      .fetch(new URL(path, link.http_base_url), {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ proof }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      .catch(() => {
        throw new Refusal(504, "environment_unreachable");
      });
    if (response.status >= 300 && response.status < 400) throw new Refusal(502, "environment_redirected");
    if (!response.ok) throw new Refusal(502, `environment_refused_${response.status}`);
    return response.json().catch(() => {
      throw new Refusal(502, "environment_response_invalid");
    });
  }

  // The owner's link to this environment, served from the relay's own allocation.
  async function readyLink(ownerId: string, environmentId: string) {
    const link = await store.link({ ownerId, environmentId });
    if (!link) throw new Refusal(403, "environment_link_not_found");
    const allocation = await store.allocation({ ownerId, environmentId });
    if (!allocation || allocation.state !== "ready" || allocation.http_base_url !== link.http_base_url) throw new Refusal(409, "managed_endpoint_not_ready");
    // Reclaimed while idle; the host gets a replacement when it comes back.
    if (allocation.tunnel_id === null) throw new Refusal(409, "tunnel_released");
    return link;
  }

  const routes: Record<string, (request: Request, match: RegExpExecArray) => Promise<Response>> = {
    ...alertRoutes({ slack: deps.slack, store, issuer, signingPrivateKey: config.signingPrivateKey, signingPublicKey: config.signingPublicKey, ownerOf, confirmAdmin: access.confirmAdmin, now, fetch: deps.fetch }),
    ...githubEventRoutes({ github: deps.github, store, issuer, sign, now, fetch: deps.fetch, background: deps.background ?? ((task) => void task.catch(() => undefined)) }),
    ...githubPassRoutes({ github: deps.github, store, issuer, now, fetch: deps.fetch }),
    ...clerkWebhookRoutes({
      webhook: deps.clerkWebhook,
      store,
      issuer,
      now,
      sign,
      deliver: (link, path, proof) => askEnvironment(link, path, proof, PUSH_TIMEOUT_MS),
      removeLink,
      finishTeardowns,
      dropSlackDestination: (ownerId) => dropSlackDestination({ slack: deps.slack, store, fetch: deps.fetch }, ownerId),
    }),
    "GET /v1/config": async () =>
      json({
        relayIssuer: issuer,
        clerkFrontendApi: config.clerkFrontendApi,
        cliClientId: config.cliClientId,
        desktopClientId: config.desktopClientId,
        ...(deps.webApp ? { clerkPublishableKey: deps.webApp.publishableKey, webJwtTemplate: deps.webApp.jwtTemplate } : {}),
        ...(deps.github ? { githubApp: { slug: deps.github.slug, events: deps.github.webhookSecret !== undefined, pass: deps.github.app !== undefined } } : {}),
        ...(deps.plansUrl ? { plansUrl: deps.plansUrl } : {}),
      }),

    // The signed-in user and everyone whose machines they can link or reach, for pickers.
    "GET /v1/owners": async (request) => {
      const userId = await userOf(request);
      const owners = await access.reachable(userId);
      return json({ userId, owners: owners.map(({ owner, name, role }) => ({ owner, name, role })) });
    },

    // A one-use challenge naming the signed-in user, and the organization they link for if any,
    // which the environment signs into its link proof. Only an organization's admins link to it.
    "POST /v1/link/challenge": async (request) => {
      const userId = await userOf(request);
      const { owner } = decodeChallengeRequest(await optionalBody(request));
      await access.resolve(userId, owner, "admin");
      const exp = seconds() + PROOF_SECONDS;
      const challenge = await sign(CHALLENGE_TYP, { iss: issuer, aud: issuer, sub: userId, jti: crypto.randomUUID(), iat: seconds(), exp, ...(owner ? { owner } : {}) });
      return json({ challenge, expiresAt: new Date(exp * 1000).toISOString() });
    },

    "POST /v1/link": async (request) => {
      const userId = await userOf(request);
      const { proof } = decodeSigned(await body(request));
      // The proof names its own key; it must then verify under that key for that environment.
      let candidate: LinkProofPayload;
      try {
        candidate = decodeLinkProof(decodeJwt(proof));
      } catch {
        throw new Refusal(400, "link_proof_invalid");
      }
      const verified = await verifyJwt({
        publicKey: candidate.environmentPublicKey,
        token: proof,
        typ: CONNECT_TYP.linkProof,
        issuer: environmentAudience(candidate.environmentId),
        audience: issuer,
        now: now(),
      }).catch(() => null);
      if (!verified || candidate.sub !== candidate.environmentId || candidate.descriptor.environmentId !== candidate.environmentId || !boundedLifetime(candidate, now())) {
        throw new Refusal(400, "link_proof_invalid");
      }
      const challenge = await verifyJwt({ publicKey: config.signingPublicKey, token: candidate.challenge, typ: CHALLENGE_TYP, issuer, audience: issuer, now: now() }).catch(() => null);
      if (!challenge || challenge.sub !== userId || typeof challenge.jti !== "string") throw new Refusal(400, "challenge_invalid");
      // The machine signs the owner it means to join, so neither the relay nor whoever holds the
      // challenge can move it to another. Membership is asked again: the challenge is a minute old.
      const challengeOwner = challenge.owner === undefined ? undefined : decodeOrgOwner(challenge.owner);
      if (candidate.owner?.id !== challengeOwner?.id) throw new Refusal(400, "owner_mismatch");
      const { owner } = await access.resolve(userId, challengeOwner, "admin");
      // Tunnels reach only a loopback port on the environment, never another host on its network.
      const { localHttpHost, localHttpPort } = candidate.origin;
      if (!LOOPBACK.has(localHttpHost.toLowerCase()) || !Number.isInteger(localHttpPort) || localHttpPort < 1 || localHttpPort > 65535) {
        throw new Refusal(400, "origin_not_allowed");
      }
      // Each ID is kept until its own expiry: a short-lived proof mustn't free a longer-lived challenge.
      const challengeExpiresAt = typeof challenge.exp === "number" ? challenge.exp * 1000 : now() + PROOF_SECONDS * 1000;
      if (
        !(await store.consumeOnce(`link-proof:${candidate.environmentId}:${candidate.jti}`, candidate.exp * 1000)) ||
        !(await store.consumeOnce(`challenge:${challenge.jti}`, challengeExpiresAt))
      ) {
        throw new Refusal(400, "replayed");
      }
      const key = { ownerId: owner.id, environmentId: candidate.environmentId };
      // The same machine linked again before its last unlink's tunnel and DNS record were deleted:
      // they go first, under the teardown's own backoff, or the link waits.
      const pending = await store.allocation(key);
      if (pending?.state === "deleting" && (await releaseAllocation(teardown, pending)) !== "released") throw new Refusal(409, "teardown_pending");
      // Named from the owner and environment together, so the hostname gives away neither. For a
      // person's own link that's the same hash as before owners, so hostnames never moved.
      const name = `rbx-${(await sha256Hex(`${owner.id}\0${candidate.environmentId}`)).slice(0, 16)}`;
      const hostname = `${name}.${config.tunnelBaseDomain}`;
      const httpBaseUrl = tunnels.baseUrlFor(hostname);
      if (config.requireHttps && !httpBaseUrl.startsWith("https://")) throw new Refusal(500, "endpoint_not_secure");
      // Each link makes or repoints a tunnel and a DNS record, so linking and removing in a loop
      // would spend the operator's Cloudflare API calls. A link takes a slot of each limit first, in
      // one statement each so concurrent links can't pass them; one refused before Cloudflare gives
      // both back, one that gets its tunnel gives the failure slot back, and any other gives the
      // day's back.
      const today = await store.take(`links:${owner.id}`, DAY_MS, LINKS_PER_OWNER_PER_DAY);
      if (!today) throw new Refusal(429, "link_rate_limited");
      const failure = await store.take(`link-failures:${owner.id}`, LINK_FAILURE_WINDOW_MS, LINK_FAILURES_PER_WINDOW);
      if (!failure) {
        await today();
        throw new Refusal(429, "link_failures_limited");
      }
      let reachedCloudflare = false;
      let provisioned: Provisioned;
      try {
        // A link stays pinned to the key it was made with. Someone holding an owner's sign-in could
        // otherwise link a key of their own and take over the tunnel; only an unlink signed by the
        // pinned key frees the link for another. The claim comes before anything touches the
        // allocation, so a request that loses, even to a concurrent one, gets no tunnel or token.
        const claim = await caps.claim(owner, {
          owner_id: owner.id,
          owner_kind: owner.kind,
          linked_by: userId,
          environment_id: candidate.environmentId,
          label: candidate.descriptor.label,
          environment_public_key: candidate.environmentPublicKey,
          http_base_url: httpBaseUrl,
        });
        if (claim.outcome === "key_mismatch") throw new Refusal(409, "environment_key_mismatch");
        if (claim.outcome === "ceiling_reached") throw new Refusal(FREE_LINK_CEILING_REACHED.status, FREE_LINK_CEILING_REACHED.error);
        if (claim.outcome === "limit_reached") {
          throw new Refusal(LINK_LIMIT_REACHED.status, LINK_LIMIT_REACHED.error, encodeLinkLimit({ error: LINK_LIMIT_REACHED.error, maxLinks: claim.maxLinks }));
        }
        // Null only if an unlink claimed the allocation since the check above.
        const allocation = await store.beginAllocation(key, { hostname, httpBaseUrl, originHost: localHttpHost, originPort: localHttpPort });
        if (!allocation) throw new Refusal(409, "teardown_pending");
        reachedCloudflare = true;
        provisioned = await provisionAllocation(teardown, allocation, { name, origin: { host: localHttpHost, port: localHttpPort }, existing: { tunnelId: allocation.tunnel_id, dnsRecordId: allocation.dns_record_id } });
      } catch (error) {
        await today();
        if (!reachedCloudflare) await failure();
        throw error;
      }
      await failure();
      return json({
        environmentId: candidate.environmentId,
        // The owner's ID, which a machine a release older reads as its owner.
        cloudUserId: owner.id,
        owner,
        linkedBy: userId,
        httpBaseUrl,
        tunnelId: provisioned.tunnelId,
        connectorToken: provisioned.connectorToken,
        relayIssuer: issuer,
        relayPublicKey: config.signingPublicKey,
      });
    },

    // Signed by the environment's key, so a machine can leave without its owner signing in.
    // The link goes even if Cloudflare fails to delete its tunnel: the claimed row stays for the
    // sweep (see teardown.ts).
    "POST /v1/unlink": async (request) => {
      const { proof } = decodeSigned(await body(request));
      let claimed: typeof UnlinkProofPayload.Type;
      try {
        claimed = decodeUnlinkProof(decodeJwt(proof));
      } catch {
        throw new Refusal(400, "unlink_proof_invalid");
      }
      const links = await store.linksForEnvironment(claimed.environmentId);
      let removed = 0;
      for (const link of links) {
        const verified = await verifyJwt({ publicKey: link.environment_public_key, token: proof, typ: CONNECT_TYP.unlinkProof, issuer: environmentAudience(link.environment_id), audience: issuer, now: now() }).catch(() => null);
        if (!verified || !boundedLifetime(claimed, now())) continue;
        if (!(await store.consumeOnce(`unlink-proof:${link.environment_id}:${link.owner_id}:${claimed.jti}`, claimed.exp * 1000))) throw new Refusal(400, "replayed");
        const key = { ownerId: link.owner_id, environmentId: link.environment_id };
        await unlinkAndRelease(teardown, key, () => store.deleteLink(key), link.environment_public_key);
        removed++;
      }
      if (removed === 0) {
        // A machine whose link was removed without it, unlinking after it heard so, is told again:
        // there's nothing left to remove, and the record stays for its other calls.
        await refuseIfRemoved({ store, issuer, now }, { proof, typ: CONNECT_TYP.unlinkProof, claimed });
        // The same machine asking again while its teardown is pending: done, and Cloudflare is
        // asked once more if the teardown is due. Only the removed link's own key gets this answer.
        if (await retryOwnTeardown(proof, claimed)) return json({ ok: true });
        throw new Refusal(403, "unlink_proof_invalid");
      }
      return json({ ok: true });
    },

    // The host can replace its tunnel, so a sweep may reclaim it while idle. Bumps the allocation's
    // generation, so a sweep that read it before this stands down: a host that's back wins.
    "POST /v1/recovery/register": async (request) => {
      const { link, allocation, key, payload } = await recoveryRequest(request, CONNECT_TYP.recovery);
      if (!(await store.registerRecovery(key, allocation.generation))) throw new Refusal(409, "allocation_changed");
      const tunnelReleased = allocation.tunnel_id === null || allocation.tunnel_id !== payload.tunnelId;
      // A host whose loopback port changed gets its tunnel's ingress pointed at the new one.
      if (!tunnelReleased && (allocation.origin_host !== payload.origin.localHttpHost || allocation.origin_port !== payload.origin.localHttpPort)) {
        await reprovision(link, key, payload.origin, { tunnelId: allocation.tunnel_id, dnsRecordId: allocation.dns_record_id });
      }
      return json({ tunnelReleased });
    },

    // A new tunnel under the same allocation, after a sweep reclaimed the old one. The hostname and
    // DNS record stay, so clients keep reaching the environment at the same address.
    "POST /v1/recovery/replace": async (request) => {
      const { link, allocation, key, payload } = await recoveryRequest(request, CONNECT_TYP.replace);
      if (allocation.tunnel_id !== null) throw new Refusal(409, "tunnel_not_released");
      const provisioned = await reprovision(link, key, payload.origin, { tunnelId: null, dnsRecordId: allocation.dns_record_id });
      return json({ tunnelId: provisioned.tunnelId, connectorToken: provisioned.connectorToken });
    },

    // The person's own links, then each organization's, with the role they hold there. When Clerk
    // can't be read, the person's own alone, with a header saying organizations are missing: the
    // answer is a bare array older clients read, so it can't carry a field.
    "GET /v1/environments": async (request) => {
      const userId = await userOf(request);
      const { owners, organizationsRead } = await access.reachableOrOwn(userId);
      const rank = new Map(owners.map((each, index) => [each.owner.id, { ...each, index }]));
      const links = (await store.linksForOwners([...rank.keys()])).toSorted((a, b) => rank.get(a.owner_id)!.index - rank.get(b.owner_id)!.index);
      const response = json(
        links.map((link) => ({
          environmentId: link.environment_id,
          label: link.label,
          httpBaseUrl: link.http_base_url,
          linkedAt: link.linked_at,
          environmentPublicKey: link.environment_public_key,
          owner: rank.get(link.owner_id)!.owner,
          role: rank.get(link.owner_id)!.role,
        })),
      );
      if (!organizationsRead) response.headers.set(ORGANIZATIONS_HEADER, "unavailable");
      return response;
    },

    // How many links each owner `GET /v1/environments` lists holds, and the cap a new one would be
    // held to, for a meter. A field says when organizations are missing, as that route's header does.
    "GET /v1/link-usage": async (request) => {
      const userId = await userOf(request);
      const { owners, organizationsRead } = await access.reachableOrOwn(userId);
      const used = new Map<string, number>();
      for (const link of await store.linksForOwners(owners.map(({ owner }) => owner.id))) used.set(link.owner_id, (used.get(link.owner_id) ?? 0) + 1);
      const usage = await Promise.all(owners.map(async ({ owner }) => ({ owner, used: used.get(owner.id) ?? 0, ...(await caps.limit(owner)) })));
      return json({ owners: usage, ...(organizationsRead ? {} : { organizationsUnavailable: true }) });
    },

    // Removes an owner's link without its machine, for an admin of the organization, or for the
    // person whose own link it is: a machine whose admin left, or that's gone or lost its key,
    // otherwise holds one of the owner's links for good.
    "POST /v1/environments/([^/]+)/unlink": async (request, match) => {
      const userId = await userOf(request);
      const environmentId = decodeURIComponent(match[1]!);
      const { owner } = decodeRemoveLink(await optionalBody(request));
      const asked = await access.resolve(userId, owner, "admin");
      const key = { ownerId: asked.owner.id, environmentId };
      const link = await store.link(key);
      if (link) {
        await removeLink(link);
        return json({ ok: true });
      }
      // Asked again after the link went but its teardown didn't: done, and Cloudflare is asked once
      // more if the teardown is due. Only an admin of the owner gets here, who could have removed it.
      const pending = await store.allocation(key);
      if (pending?.state === "deleting") {
        await releaseAllocation(teardown, pending);
        return json({ ok: true });
      }
      throw new Refusal(403, "environment_link_not_found");
    },

    "POST /v1/environments/([^/]+)/connect": async (request, match) => {
      const userId = await userOf(request);
      const environmentId = decodeURIComponent(match[1]!);
      const { clientProofKeyThumbprint, owner } = decodeConnect(await body(request));
      if (!clientProofKeyThumbprint.trim()) throw new Refusal(400, "client_proof_key_missing");
      const asked = await access.resolve(userId, owner, "member");
      const link = await readyLink(asked.owner.id, environmentId);
      const nonce = crypto.randomUUID();
      // For the member asking, through the owner, at the role Clerk gives them there. A person is
      // an admin of their own machine.
      const proof = await sign(CONNECT_TYP.mintRequest, {
        iss: issuer,
        aud: environmentAudience(environmentId),
        sub: userId,
        jti: crypto.randomUUID(),
        iat: seconds(),
        exp: seconds() + PROOF_SECONDS,
        environmentId,
        clientProofKeyThumbprint,
        cnf: { jkt: clientProofKeyThumbprint },
        nonce,
        scope: ["environment:connect"],
        ...(owner ? { owner } : {}),
        role: asked.role,
      });
      const answer = decodeMintResponse(await askEnvironment(link, "/api/connect/mint", proof));
      // Only the linked environment's key can produce this, bound to our nonce and the client's key,
      // so another process behind the tunnel can't hand the client its own credential.
      const signed = await verifyJwt({ publicKey: link.environment_public_key, token: answer.proof, typ: CONNECT_TYP.mintResponse, issuer: environmentAudience(environmentId), audience: issuer, now: now() })
        .then(decodeMintResponsePayload)
        .catch(() => null);
      if (
        !signed ||
        signed.environmentId !== environmentId ||
        signed.requestNonce !== nonce ||
        signed.clientProofKeyThumbprint !== clientProofKeyThumbprint ||
        signed.credential !== answer.credential ||
        signed.exp !== Math.floor(Date.parse(answer.expiresAt) / 1000)
      ) {
        throw new Refusal(502, "environment_response_invalid");
      }
      if (!grantFits(signed, { ...asked, memberId: userId })) throw new Refusal(502, "environment_grant_invalid");
      return json({ environmentId, httpBaseUrl: link.http_base_url, credential: answer.credential, expiresAt: answer.expiresAt });
    },

    "GET /v1/environments/([^/]+)/status": async (request, match) => {
      const userId = await userOf(request);
      const environmentId = decodeURIComponent(match[1]!);
      const { owner } = await access.resolve(userId, orgOf(request), "member");
      const link = await readyLink(owner.id, environmentId).catch((error: unknown) => {
        if (error instanceof Refusal && error.message === "tunnel_released") return null;
        throw error;
      });
      if (!link) return json({ environmentId, status: "offline", checkedAt: null });
      const nonce = crypto.randomUUID();
      // A health check asks nothing for anyone, so it names the owner the machine is linked to,
      // which every machine checks `sub` against, rather than the member.
      const proof = await sign(CONNECT_TYP.healthRequest, {
        iss: issuer,
        aud: environmentAudience(environmentId),
        sub: owner.id,
        jti: crypto.randomUUID(),
        iat: seconds(),
        exp: seconds() + PROOF_SECONDS,
        environmentId,
        nonce,
        scope: ["environment:status"],
      });
      const answer = await askEnvironment(link, "/api/connect/health", proof).then(decodeHealthResponse).catch(() => null);
      const signed = answer
        ? await verifyJwt({ publicKey: link.environment_public_key, token: answer.proof, typ: CONNECT_TYP.healthResponse, issuer: environmentAudience(environmentId), audience: issuer, now: now() })
            .then(decodeHealthResponsePayload)
            .catch(() => null)
        : null;
      const online = answer !== null && signed !== null && signed.requestNonce === nonce && signed.environmentId === environmentId && signed.checkedAt === answer.checkedAt;
      return json({ environmentId, status: online ? "online" : "offline", checkedAt: online ? answer.checkedAt : null });
    },
  };

  // Checks a recovery or replace request: signed by the environment's pinned key for its link's
  // owner, short-lived, used once, for a loopback origin, with an allocation to act on.
  async function recoveryRequest(request: Request, typ: string) {
    const { proof } = decodeSigned(await body(request));
    let claimed: typeof RecoveryProofPayload.Type;
    try {
      claimed = decodeRecoveryProof(decodeJwt(proof));
    } catch {
      throw new Refusal(400, "recovery_proof_invalid");
    }
    // By the owner's ID alone; see RecoveryProofPayload.
    const key = { ownerId: claimed.cloudUserId, environmentId: claimed.environmentId };
    const link = await store.link(key);
    const verified = link
      ? await verifyJwt({ publicKey: link.environment_public_key, token: proof, typ, issuer: environmentAudience(claimed.environmentId), audience: issuer, now: now() }).catch(() => null)
      : null;
    if (!verified) await refuseIfRemoved({ store, issuer, now }, { proof, typ, claimed, ownerId: key.ownerId });
    if (!link || !verified || claimed.sub !== claimed.environmentId || !boundedLifetime(claimed, now())) throw new Refusal(403, "recovery_proof_invalid");
    if (!(await store.consumeOnce(`recovery:${claimed.environmentId}:${claimed.jti}`, claimed.exp * 1000))) throw new Refusal(400, "replayed");
    const { localHttpHost, localHttpPort } = claimed.origin;
    if (!LOOPBACK.has(localHttpHost.toLowerCase()) || !Number.isInteger(localHttpPort) || localHttpPort < 1 || localHttpPort > 65535) throw new Refusal(400, "origin_not_allowed");
    const allocation = await store.allocation(key);
    if (!allocation || allocation.state !== "ready") throw new Refusal(409, "managed_endpoint_not_ready");
    return { link, allocation, key, payload: claimed };
  }

  // Provisions again under the same allocation and hostname, at a new generation.
  async function reprovision(link: Link, key: { ownerId: string; environmentId: string }, origin: { localHttpHost: string; localHttpPort: number }, existing: { tunnelId: string | null; dnsRecordId: string | null }) {
    const current = (await store.allocation(key))!;
    const allocation = await store.beginAllocation(key, { hostname: current.hostname, httpBaseUrl: link.http_base_url, originHost: origin.localHttpHost, originPort: origin.localHttpPort });
    // An unlink claimed it since the caller read it.
    if (!allocation) throw new Refusal(409, "managed_endpoint_not_ready");
    return provisionAllocation(teardown, allocation, { name: current.hostname.split(".")[0]!, origin: { host: origin.localHttpHost, port: origin.localHttpPort }, existing });
  }

  // Unlinks a machine without it asking: the link, its subscriptions and its slot go, and its tunnel
  // and DNS record are released, or left to the sweep if Cloudflare fails. The removed link's key is
  // kept, so the machine's next signed call is answered 410 link_removed (see removedLink.ts); its
  // connector loses the deleted tunnel meanwhile, and asking for a new one is such a call.
  async function removeLink(link: Link) {
    await unlinkAndRelease(teardown, { ownerId: link.owner_id, environmentId: link.environment_id }, () => store.deleteLinkWithoutMachine(link), link.environment_public_key);
  }

  // Whether `proof` is the machine's own unlink for a link whose teardown is pending, checked
  // against the key that link had; if so, its teardown is tried again when due. Each proof counts
  // once, so a replay can't ask again.
  async function retryOwnTeardown(proof: string, claimed: typeof UnlinkProofPayload.Type) {
    if (!boundedLifetime(claimed, now())) return false;
    for (const allocation of await store.pendingTeardowns(claimed.environmentId)) {
      const verified = await verifyJwt({ publicKey: allocation.teardown_key ?? "", token: proof, typ: CONNECT_TYP.unlinkProof, issuer: environmentAudience(claimed.environmentId), audience: issuer, now: now() }).catch(() => null);
      if (!verified) continue;
      if (!(await store.consumeOnce(`unlink-proof:${allocation.environment_id}:${allocation.owner_id}:${claimed.jti}`, claimed.exp * 1000))) throw new Refusal(400, "replayed");
      await releaseAllocation(teardown, allocation);
      return true;
    }
    return false;
  }

  // Retries an owner's pending teardowns that are due, and says how many are still pending.
  async function finishTeardowns(ownerId: string) {
    let pending = 0;
    for (const allocation of await store.teardownsForOwner(ownerId)) {
      if ((await releaseAllocation(teardown, allocation)) !== "released") pending++;
    }
    return pending;
  }

  async function dispatch(request: Request) {
    const { pathname } = new URL(request.url);
    for (const [route, handle] of Object.entries(routes)) {
      const [method, pattern] = route.split(" ") as [string, string];
      const match = new RegExp(`^${pattern}$`).exec(pathname);
      if (match && request.method === method) {
        try {
          return await handle(request, match);
        } catch (error) {
          if (error instanceof Refusal) return json(error.body, error.status);
          if (error instanceof Error && error.name === "SchemaError") return json({ error: "invalid_request" }, 400);
          console.error("relay error", error instanceof Error ? error.name : "unknown");
          return json({ error: "internal_error" }, 500);
        }
      }
    }
    return json({ error: "not_found" }, 404);
  }

  // Only a relay that runs the hosted web app answers a browser page at all.
  const cors = deps.webApp ? corsFor(deps.webApp.origins) : null;

  return {
    releaseAllocation: (allocation: Allocation) => releaseAllocation(teardown, allocation),
    // Pending teardowns run whatever the cleanup mode: the relay already decided to delete those.
    // The link total is the operator's warning before the free link ceiling refuses anyone. It's
    // only a report, so a failed count reads as unknown instead of skipping the reclaim and retries.
    sweep: async () => {
      const links = linkTotals(await store.countLinks().catch(() => null), deps.freeLinkCeiling);
      if (links.nearCeiling) console.warn(JSON.stringify({ nearFreeLinkCeiling: { total: links.total, ceiling: links.ceiling } }));
      return {
        ...(await sweepIdleTunnels({ store, tunnels, mode: config.cleanupMode, tunnelBaseDomain: config.tunnelBaseDomain, now })),
        teardowns: await retryTeardowns(teardown),
        links,
      };
    },
    async fetch(request: Request) {
      if (!cors) return dispatch(request);
      return cors.preflight(request) ?? cors.answer(request, await dispatch(request));
    },
  };
}
