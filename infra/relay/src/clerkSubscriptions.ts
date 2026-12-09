import type { Owner } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";

// The Clerk Billing plans an owner holds now, read from the Backend API's
// `GET /v1/users/{id}/billing/subscription` or `GET /v1/organizations/{id}/billing/subscription`.
// A person is asked about their own plans and an organization about its own, never across.
// Any failure throws an error whose message is a short fixed reason, never the key or Clerk's answer.

export interface Subscriptions {
  plansOf(owner: Owner): Promise<ReadonlyArray<string>>;
}

// Item statuses that hold the plan. `canceled` keeps it until the period ends, when Clerk moves the
// item to `ended`. `past_due` doesn't: its payment failed, and a link is a lasting Cloudflare
// resource. Machines already linked still relink, so a lapse only blocks new ones past the free cap.
// A free trial doesn't count either, for the same reason: links made in it would outlast it.
const HOLDING = new Set(["active", "canceled"]);
const TIMEOUT_MS = 5_000;

const Subscription = Schema.Struct({
  subscription_items: Schema.Array(Schema.Struct({ status: Schema.String, is_free_trial: Schema.optional(Schema.Boolean), plan: Schema.optional(Schema.NullOr(Schema.Struct({ slug: Schema.String }))) })),
});
const decodeSubscription = Schema.decodeUnknownOption(Subscription);

export function clerkSubscriptions(config: { secretKey: string; fetch: typeof fetch; apiBase?: string; timeoutMs?: number }): Subscriptions {
  const base = (config.apiBase ?? "https://api.clerk.com").replace(/\/+$/, "");
  return {
    async plansOf(owner) {
      const path = owner.kind === "org" ? "organizations" : "users";
      const signal = AbortSignal.timeout(config.timeoutMs ?? TIMEOUT_MS);
      const response = await config
        .fetch(`${base}/v1/${path}/${encodeURIComponent(owner.id)}/billing/subscription`, { headers: { authorization: `Bearer ${config.secretKey}` }, redirect: "manual", signal })
        .catch(() => null);
      if (!response) throw new Error(signal.aborted ? "timeout" : "unreachable");
      if (!response.ok) throw new Error(`status_${response.status}`);
      const body = await response.json().catch(() => {
        if (signal.aborted) throw new Error("timeout");
        return null;
      });
      const subscription = decodeSubscription(body);
      if (subscription._tag === "None") throw new Error("invalid_answer");
      return subscription.value.subscription_items.flatMap((item) => (item.plan && HOLDING.has(item.status) && !item.is_free_trial ? [item.plan.slug] : []));
    },
  };
}
