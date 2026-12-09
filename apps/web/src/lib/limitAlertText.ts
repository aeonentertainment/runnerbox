import type { plansAction } from "./plansAction.ts";
import type { linkStanding } from "./linkStanding.ts";

// What the alert at an owner's cap says, for `owner` by name. Unlinking frees a place only once the
// owner is under its cap, so one past it (a lapsed plan) says how many to unlink. A plan is offered
// only where the person can act on it, and the operator's cap of 0 offers nothing.
export function limitAlertText(owner: string, standing: NonNullable<ReturnType<typeof linkStanding>>, action: ReturnType<typeof plansAction>) {
  const { used, limit, plansUpTo } = standing;
  if (limit === 0) return { title: `${owner} may link no environments on this relay.`, description: null };
  const title = used > limit ? `${owner} has ${used} environments linked, over its cap of ${limit}.` : `${owner} is at its cap of ${limit} linked ${limit === 1 ? "environment" : "environments"}.`;
  const surplus = used - limit + 1;
  const unlink = `Unlink ${surplus === 1 ? "one" : surplus}`;
  if (action === null || plansUpTo === null) return { title, description: `${unlink} to link another.` };
  if (action === "ask") return { title, description: `${unlink}, or ask whoever manages its billing for a plan with up to ${plansUpTo}.` };
  return { title, description: `${unlink}, or choose a plan with up to ${plansUpTo}.` };
}
