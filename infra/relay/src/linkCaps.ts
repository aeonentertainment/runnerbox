import type { Owner } from "@runnerbox/contracts";
import type { Subscriptions } from "./clerkSubscriptions.ts";
import { MEMBERSHIP_LOOKUPS_PER_10_SECONDS } from "./ownerAccess.ts";
import type { PlanLinkLimits } from "./planLimits.ts";
import type { Link, RelayStore } from "./store.ts";

// How many links an owner may hold, following T3 Code's relay (ManagedTunnelLimits.ts). The
// operator's override for the owner is its exact cap. Otherwise the free cap holds, and with it the
// relay's free link ceiling, if set. A paid plan raises only the free cap, and Clerk is asked only
// when a new link at it is refused, by the cap or the ceiling, so owners under both never wait on
// Clerk. A claim at a plan's number, or at an override, ignores the ceiling: someone paid for it,
// or the operator decided it. Any failure there keeps the free answer. A machine the owner already
// holds relinks at any count without asking, so a downgrade or an outage only blocks new machines.

// Each link is a tunnel and a DNS record in the operator's Cloudflare account, so an owner (a
// person or an organization) can hold only a few. T3 Code's relay caps its accounts the same way.
export const MAX_LINKS_PER_OWNER = 3;
// A refused link costs its owner nothing, so a loop at the cap could ask Clerk without end. A
// person upgrading tries a few times; past this the free cap answers without asking.
export const PLAN_LOOKUPS_PER_OWNER_PER_MINUTE = 10;

export type PlanCaps = { limits: PlanLinkLimits; subscriptions: Subscriptions };

export type LinkClaim = { readonly outcome: "claimed" | "key_mismatch" | "ceiling_reached" } | { readonly outcome: "limit_reached"; readonly maxLinks: number };

// `freeLinkCeiling`: links in all past which no new free link is made; see freeLinkCeiling.ts.
export function linkCaps(deps: { store: RelayStore; plans: PlanCaps | undefined; freeLinkCeiling: number | undefined }) {
  const { store, plans } = deps;
  const answer = (outcome: Awaited<ReturnType<RelayStore["claimLink"]>>, maxLinks: number): LinkClaim =>
    outcome === "limit_reached" ? { outcome, maxLinks } : { outcome };

  // The most links any plan the owner holds gives, or 0. Lookups share the relay's Clerk budget
  // with membership lookups, which keeps the relay under Clerk's instance limit; a crowd of owners
  // at the cap can spend it, and organizations are unavailable until it refills (ownerAccess.ts).
  async function planCap(owner: Owner) {
    const limits = plans?.limits[owner.kind];
    if (!plans || !limits?.size) return 0;
    if (!(await store.countWithin(`plan-lookup:${owner.id}`, 60_000, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE))) return 0;
    if (!(await store.countWithin("membership-all", 10_000, MEMBERSHIP_LOOKUPS_PER_10_SECONDS))) return 0;
    try {
      return Math.max(0, ...(await plans.subscriptions.plansOf(owner)).map((plan) => limits.get(plan) ?? 0));
    } catch (error) {
      console.warn(JSON.stringify({ planLookupFailed: error instanceof Error ? error.message : "unknown" }));
      return 0;
    }
  }

  return {
    async claim(owner: Owner, link: Omit<Link, "linked_at">): Promise<LinkClaim> {
      const override = await store.linkLimitOverride(owner.id);
      if (override !== null) return answer(await store.claimLink(link, override), override);
      const free = await store.claimLink(link, MAX_LINKS_PER_OWNER, deps.freeLinkCeiling ?? null);
      if (free === "claimed" || free === "key_mismatch") return { outcome: free };
      const raised = await planCap(owner);
      if (raised <= MAX_LINKS_PER_OWNER) return answer(free, MAX_LINKS_PER_OWNER);
      return answer(await store.claimLink(link, raised), raised);
    },
  };
}
