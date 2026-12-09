import type { LinkUsage } from "@runnerbox/contracts";
import type { ActiveOrganization } from "../platform/clerkBridge.ts";

// Where the person can reach plans: the hosted page's Clerk, signed in, with its active
// organization; or, elsewhere, the page the relay names for plans, if any.
export type PlansPlace = { readonly kind: "clerk"; readonly activeOrganization: ActiveOrganization | null } | { readonly kind: "link"; readonly plansUrl: string | null };

// Which plans action an owner's meter offers, and none unless a plan would raise its cap. Clerk's
// Billing tab shows the person's own plan, or the active organization's, so an organization gets
// one only while it's Clerk's active one and the person may manage its billing.
export function plansAction(usage: Pick<LinkUsage, "owner" | "plansUpTo">, place: PlansPlace): "account" | "organization" | "link" | null {
  if (usage.plansUpTo === undefined) return null;
  if (place.kind === "link") return place.plansUrl === null ? null : "link";
  if (usage.owner.kind === "user") return "account";
  const active = place.activeOrganization;
  return active !== null && active.id === usage.owner.id && active.managesBilling ? "organization" : null;
}
