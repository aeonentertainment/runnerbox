import type { Owner } from "@runnerbox/contracts";
import type { Subscriptions } from "./clerkSubscriptions.ts";
import { MEMBERSHIP_LOOKUPS_PER_10_SECONDS } from "./ownerAccess.ts";
import type { PlanLinkLimits } from "./planLimits.ts";
import type { Link, RelayStore } from "./store.ts";

// How many links an owner may hold, following T3 Code's relay (ManagedTunnelLimits.ts). The base
// cap is the operator's override for the owner, else the free cap. A paid plan raises only the free
// cap, and Clerk is asked only when a new link would pass it, so owners under it never wait on
// Clerk. Any failure there keeps the lower cap. A machine the owner already holds relinks at any
// count without asking, so a downgrade or an outage only blocks new machines.

// Each link is a tunnel and a DNS record in the operator's Cloudflare account, so an owner (a
// person or an organization) can hold only a few. T3 Code's relay caps its accounts the same way.
export const MAX_LINKS_PER_OWNER = 3;
// A refused link costs its owner nothing, so a loop at the cap could ask Clerk without end. A
// person upgrading tries a few times; past this the free cap answers without asking.
export const PLAN_LOOKUPS_PER_OWNER_PER_MINUTE = 10;

export type PlanCaps = { limits: PlanLinkLimits; subscriptions: Subscriptions };

export type LinkClaim = { readonly outcome: "claimed" | "key_mismatch" } | { readonly outcome: "limit_reached"; readonly maxLinks: number };

export function linkCaps(deps: { store: RelayStore; plans: PlanCaps | undefined }) {
  const { store, plans } = deps;

  // The most links any plan the owner holds gives, or 0. Lookups share the relay's Clerk budget
  // with membership lookups, which keeps the relay under Clerk's instance limit; a crowd of owners
  // at the cap can spend it, and organizations are unavailable until it refills (ownerAccess.ts).
  async function planCap(owner: Owner, limits: ReadonlyMap<string, number>, subscriptions: Subscriptions) {
    if (!(await store.countWithin(`plan-lookup:${owner.id}`, 60_000, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE))) return 0;
    if (!(await store.countWithin("membership-all", 10_000, MEMBERSHIP_LOOKUPS_PER_10_SECONDS))) return 0;
    try {
      return Math.max(0, ...(await subscriptions.plansOf(owner)).map((plan) => limits.get(plan) ?? 0));
    } catch (error) {
      console.warn(JSON.stringify({ planLookupFailed: error instanceof Error ? error.message : "unknown" }));
      return 0;
    }
  }

  return {
    async claim(owner: Owner, link: Omit<Link, "linked_at">): Promise<LinkClaim> {
      const override = await store.linkLimitOverride(owner.id);
      const baseCap = override ?? MAX_LINKS_PER_OWNER;
      const first = await store.claimLink(link, baseCap);
      if (first !== "limit_reached") return { outcome: first };
      const limits = plans?.limits[owner.kind];
      if (override !== null || !plans || !limits?.size) return { outcome: "limit_reached", maxLinks: baseCap };
      const raised = await planCap(owner, limits, plans.subscriptions);
      if (raised <= baseCap) return { outcome: "limit_reached", maxLinks: baseCap };
      const second = await store.claimLink(link, raised);
      return second === "limit_reached" ? { outcome: "limit_reached", maxLinks: raised } : { outcome: second };
    },
  };
}
