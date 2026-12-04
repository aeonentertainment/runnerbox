import { boundedLifetime, verifyJwt } from "@runnerbox/connect/jwt";
import { environmentAudience, GitHubSubscribeProofPayload, GitHubSubscribeRequest, MAX_SUBSCRIBED_REPOSITORIES, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { decodeJwt } from "jose";
import { installationAdmin, pushAccess } from "./githubAccess.ts";
import { githubApi } from "./githubApi.ts";
import { type DeliveryCounts, forwardEvent } from "./githubForward.ts";
import { readCapped, routedEvent, signedByGitHub } from "./githubWebhook.ts";
import { json, Refusal } from "./http.ts";
import type { RelayStore } from "./store.ts";

// The GitHub App's events, for linked environments that asked for them. GitHub posts the App's
// webhooks here; an environment subscribes with its linked key and its user's GitHub token, which
// is checked at GitHub and dropped; each event goes on to the environments subscribed to it. The
// relay keeps subscriptions and delivery IDs, never anything from an event.

export type GitHubAppConfig = {
  // Where the App is installed from, github.com/apps/<slug>. Clients compare it with their own App.
  slug: string;
  // Checks that a delivery came from GitHub. Unset until the operator turns the App's webhook on;
  // the event and subscription routes then answer 404.
  webhookSecret: string | undefined;
};

type Deps = {
  github: GitHubAppConfig | undefined;
  store: RelayStore;
  issuer: string;
  sign: (typ: string, payload: Record<string, unknown>) => Promise<string>;
  now: () => number;
  fetch: typeof fetch;
  // Runs after the answer to GitHub, as the Worker's waitUntil does.
  background: (task: Promise<DeliveryCounts>) => void;
};

const PROOF_SECONDS = 120;
const SUBSCRIPTION_MS = 24 * 60 * 60_000;
// GitHub retries a delivery only by hand, within minutes; one that comes back later is dropped by
// the environment, which keeps each `jti` too.
const DELIVERY_KEEP_MS = 10 * 60_000;
export const MAX_INSTALLATIONS = 10;
export const SUBSCRIBES_PER_MINUTE = 10;
// Counted only for events someone subscribed to, so unwatched activity can't use them up. A
// workflow run's jobs each send three events, and a 256-job matrix fits in the runner limit.
export const RUNNER_EVENTS_PER_MINUTE = 1200;
export const PULL_REQUEST_EVENTS_PER_MINUTE = 120;
// Each delivery is a subrequest, and a Worker on the free plan gets 50 an invocation.
const MAX_SUBSCRIBERS = 40;

const decodeRequest = Schema.decodeUnknownSync(GitHubSubscribeRequest);
const decodeProof = Schema.decodeUnknownSync(GitHubSubscribeProofPayload);

export function githubEventRoutes(deps: Deps): Record<string, (request: Request) => Promise<Response>> {
  const { store, issuer, now } = deps;
  const github = githubApi(deps.fetch);
  const webhookSecret = () => {
    if (!deps.github?.webhookSecret) throw new Refusal(404, "github_not_configured");
    return deps.github.webhookSecret;
  };

  return {
    // The App's webhook URL. Anything but the events below is answered and dropped unread.
    "POST /v1/github/events": async (request) => {
      const secret = webhookSecret();
      const raw = await readCapped(request);
      if (!raw) throw new Refusal(413, "payload_too_large");
      if (!(await signedByGitHub(secret, raw, request.headers.get("x-hub-signature-256")))) throw new Refusal(401, "signature_invalid");
      const routed = routedEvent(request.headers.get("x-github-event"), new TextDecoder().decode(raw));
      if (!routed) return json({ outcome: "ignored" }, 202);
      const deliveryId = request.headers.get("x-github-delivery") ?? "";
      if (!/^[\w-]{1,100}$/.test(deliveryId)) throw new Refusal(400, "invalid_request");
      if (!(await store.consumeOnce(`github-delivery:${deliveryId}`, now() + DELIVERY_KEEP_MS))) return json({ outcome: "duplicate" }, 202);
      const subscribers = await store.subscribers(routed.kind, routed.target, MAX_SUBSCRIBERS);
      if (subscribers.length === 0) return json({ outcome: "accepted", environments: 0 }, 202);
      // Runner events per installation, pull request events per repository, each on its own counter.
      const limit = routed.kind === "runners" ? RUNNER_EVENTS_PER_MINUTE : PULL_REQUEST_EVENTS_PER_MINUTE;
      if (!(await store.countWithin(`github-forward:${routed.kind}:${routed.target}`, 60_000, limit))) return json({ outcome: "limited" }, 202);
      deps.background(forwardEvent({ issuer, sign: deps.sign, fetch: deps.fetch, now }, { deliveryId, routed, subscribers }));
      return json({ outcome: "accepted", environments: subscribers.length }, 202);
    },

    // A linked environment asking for events, signed with its pinned key. Renewing is the same call.
    "POST /v1/github/subscriptions": async (request) => {
      webhookSecret();
      const { proof, githubToken } = decodeRequest(await request.json().catch(() => null));
      let claimed: GitHubSubscribeProofPayload;
      try {
        claimed = decodeProof(decodeJwt(proof));
      } catch {
        throw new Refusal(400, "subscribe_proof_invalid");
      }
      const key = { userId: claimed.cloudUserId, environmentId: claimed.environmentId };
      // A missing link is refused like a bad signature, so a caller can't learn which links exist.
      const link = await store.link(key);
      const verified = link
        ? await verifyJwt({ publicKey: link.environment_public_key, token: proof, typ: RELAY_GITHUB_TYP.subscribe, issuer: environmentAudience(claimed.environmentId), audience: issuer, now: now() }).catch(() => null)
        : null;
      if (!verified || claimed.sub !== claimed.environmentId || !boundedLifetime(claimed, now(), PROOF_SECONDS)) throw new Refusal(400, "subscribe_proof_invalid");
      if (!(await store.consumeOnce(`github-subscribe:${claimed.environmentId}:${claimed.jti}`, claimed.exp * 1000))) throw new Refusal(400, "replayed");
      if (!(await store.countWithin(`github-subscribe:${claimed.environmentId}`, 60_000, SUBSCRIBES_PER_MINUTE))) throw new Refusal(429, "rate_limited");
      const expiresAt = now() + SUBSCRIPTION_MS;
      const subscription = { ...key, expiresAt };
      const { topic } = claimed;

      if (topic._tag === "runners") {
        const admin = await installationAdmin(github, githubToken, topic.installationId);
        if (!(await store.subscribe({ ...subscription, kind: "runners", target: topic.installationId }, MAX_INSTALLATIONS))) throw new Refusal(409, "too_many_installations");
        return json({ _tag: "runners", installationId: topic.installationId, ...admin, expiresAt: new Date(expiresAt).toISOString() });
      }

      const subscribed: Array<{ repository: string; expiresAt: string }> = [];
      const refused: Array<{ repository: string; reason: "repository_not_found" | "no_push_access" | "too_many_repositories" }> = [];
      const names = [...new Map(topic.repositories.map((name) => [name.toLowerCase(), name])).values()];
      for (const repository of names) {
        const access = await pushAccess(github, githubToken, repository);
        if ("refused" in access) refused.push({ repository, reason: access.refused });
        else if (!(await store.subscribe({ ...subscription, kind: "pull_requests", target: access.id }, MAX_SUBSCRIBED_REPOSITORIES))) refused.push({ repository, reason: "too_many_repositories" });
        else subscribed.push({ repository, expiresAt: new Date(expiresAt).toISOString() });
      }
      return json({ _tag: "pullRequests", subscribed, refused });
    },
  };
}
