import type { LinkUsage } from "@runnerbox/contracts";

// What an owner's meter shows: nothing until the relay has said both how many links it holds and
// its cap, then whether it's at or past that cap, and the most a plan would give, if one would help.
export function linkStanding(usage: LinkUsage | null | undefined) {
  if (!usage || usage.limit === null) return null;
  return { used: usage.used, limit: usage.limit, full: usage.used >= usage.limit, plansUpTo: usage.plansUpTo ?? null };
}
