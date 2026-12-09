import type { LinkUsage } from "@runnerbox/contracts";

// Where the person can reach plans: the hosted page's Clerk, with the organizations whose billing
// they may manage; or, elsewhere, the page the relay names for plans, if any.
export type PlansPlace = { readonly kind: "clerk"; readonly billing: ReadonlyArray<string> } | { readonly kind: "link"; readonly plansUrl: string | null };

// How an owner's meter leads to a plan: a button to the person's own Billing tab, an
// organization's, or the relay's plans page; "ask" where a plan would help but only someone who
// manages the organization's billing may choose it; null where no plan would raise the cap. A cap
// of 0 is the relay operator's, and no plan raises it.
export function plansAction(usage: Pick<LinkUsage, "owner" | "limit" | "plansUpTo">, place: PlansPlace): "account" | "organization" | "link" | "ask" | null {
  if (usage.plansUpTo === undefined || usage.limit === 0) return null;
  if (place.kind === "link") return place.plansUrl === null ? null : "link";
  if (usage.owner.kind === "user") return "account";
  return place.billing.includes(usage.owner.id) ? "organization" : "ask";
}
