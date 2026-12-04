import { environmentAudience, type GitHubEventPayload, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import type { Routed } from "./githubWebhook.ts";
import type { Subscriber } from "./store.ts";

// Sends one event to each environment subscribed to it, at its own tunnel address, after T3 Code's
// HookForwarder: one POST each, a short timeout, no retry and no redirect. An environment that's
// offline misses the event; its own slow poll covers it. Only counts come back, never names.

const TIMEOUT_MS = 5_000;
const LIFETIME_SECONDS = 60;

export type DeliveryCounts = { environments: number; forwarded: number; failed: number };

export async function forwardEvent(
  deps: { issuer: string; sign: (typ: string, payload: GitHubEventPayload) => Promise<string>; fetch: typeof fetch; now: () => number },
  input: { deliveryId: string; routed: Routed; subscribers: ReadonlyArray<Subscriber> },
): Promise<DeliveryCounts> {
  const iat = Math.floor(deps.now() / 1000);
  const outcomes = await Promise.all(
    input.subscribers.map(async (subscriber) => {
      const event = await deps.sign(RELAY_GITHUB_TYP.event, {
        iss: deps.issuer,
        aud: environmentAudience(subscriber.environment_id),
        // The owner the machine is linked to, which it checks against its own link.
        sub: subscriber.owner_id,
        jti: input.deliveryId,
        iat,
        exp: iat + LIFETIME_SECONDS,
        environmentId: subscriber.environment_id,
        event: input.routed.event,
      });
      const response = await deps
        .fetch(new URL("/api/github/events", subscriber.http_base_url), {
          method: "POST",
          redirect: "manual",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        .catch(() => null);
      await response?.body?.cancel().catch(() => undefined);
      return response?.ok === true;
    }),
  );
  const forwarded = outcomes.filter(Boolean).length;
  return { environments: outcomes.length, forwarded, failed: outcomes.length - forwarded };
}
