import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import type { OwnerKind } from "./store.ts";

// PLAN_LINK_LIMITS: the links each paid plan holds, for people's plans and organizations' apart,
// as `<user|org>:<plan slug>=<links>` separated by commas, such as `user:plus=10,org:team=25`. The
// slug is the plan's key in Clerk Billing. A plan named only for one kind never raises the other's
// cap. Unset or blank means no plans: every owner has the free cap and Clerk is never asked.
export type PlanLinkLimits = Readonly<Record<OwnerKind, ReadonlyMap<string, number>>>;

const ENTRY = /^(?<kind>user|org):(?<plan>[A-Za-z0-9_-]{1,64})=(?<links>\d{1,5})$/;

// A malformed value throws, naming the entry, so a typo stops the relay at start instead of
// quietly selling plans that raise nothing. A plan's number is only ever asked for past the free
// cap, so one at or below it is a typo too.
export function planLinkLimits(value: string | undefined): PlanLinkLimits | undefined {
  const entries = (value ?? "").split(",").map((entry) => entry.trim());
  if (entries.every((entry) => entry === "")) return undefined;
  const limits = { user: new Map<string, number>(), org: new Map<string, number>() };
  for (const entry of entries) {
    const groups = ENTRY.exec(entry)?.groups;
    if (!groups?.plan || !groups.links) throw new Error(`PLAN_LINK_LIMITS: "${entry}" isn't <user|org>:<plan slug>=<links>.`);
    const plans = groups.kind === "org" ? limits.org : limits.user;
    if (plans.has(groups.plan)) throw new Error(`PLAN_LINK_LIMITS: ${entry} names a plan twice.`);
    const links = Number(groups.links);
    if (links <= MAX_LINKS_PER_OWNER) throw new Error(`PLAN_LINK_LIMITS: ${entry} isn't above the free cap of ${MAX_LINKS_PER_OWNER}.`);
    plans.set(groups.plan, links);
  }
  return limits;
}
