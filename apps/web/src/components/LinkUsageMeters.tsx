import { useAtomValue } from "@effect/atom-react";
import type { LinkedEnvironment } from "@runnerbox/contracts";
import { useStore } from "zustand";
import { useOwnerName } from "../hooks/useOwnerName.ts";
import { answerOf } from "../lib/answer.ts";
import { linkStanding } from "../lib/linkStanding.ts";
import { plansAction, type PlansPlace } from "../lib/plansAction.ts";
import { usageOwners } from "../lib/usageOwners.ts";
import { hostedSignIn } from "../platform/hostedSignIn.ts";
import { runtime } from "../runtime.ts";
import { linkUsageAtom, plansUrlAtom } from "../state/connect.ts";
import { TunnelLimitAlert, TunnelUsageMeter } from "./cloud/TunnelUsage.tsx";
import { Button } from "./ui/button.tsx";

type OpenPlans = Record<NonNullable<ReturnType<typeof plansAction>>, () => void>;

// Above the Connect list, each owner's linked environments against its cap: the person's own, each
// organization in the list, and the hosted page's active one. An owner at its cap gets an alert,
// and where a plan would raise it, a way to plans: Clerk's Billing on the hosted page, the relay's
// plans page elsewhere.
export function LinkUsageMeters({ environments }: { environments: ReadonlyArray<LinkedEnvironment> }) {
  const clerk = useStore(hostedSignIn, (state) => (state.phase === "ready" ? state : null));
  const plansUrl = answerOf(useAtomValue(plansUrlAtom)).data ?? null;
  const place: PlansPlace = clerk === null ? { kind: "link", plansUrl } : { kind: "clerk", activeOrganization: clerk.organization };
  const openPlans: OpenPlans = {
    account: () => clerk?.openAccount("billing"),
    organization: () => clerk?.openOrganizationBilling(),
    // The desktop's main opens the page its relay names, in the system browser.
    link: () => void runtime.connect?.openPlans?.().catch(() => undefined),
  };
  // Owner names show only once two meters do: one shown alone needs no name.
  return (
    <div className="group/usage flex flex-col gap-3 pb-3 empty:hidden">
      {usageOwners(environments, clerk?.organization?.id ?? null).map((organizationId) => (
        <OwnerUsage key={organizationId ?? "personal"} organizationId={organizationId} activeName={clerk?.organization?.id === organizationId ? clerk.organization.name : null} place={place} openPlans={openPlans} />
      ))}
    </div>
  );
}

// Nothing until the relay says both the count and the cap.
function OwnerUsage({ organizationId, activeName, place, openPlans }: { organizationId: string | null; activeName: string | null; place: PlansPlace; openPlans: OpenPlans }) {
  const usage = answerOf(useAtomValue(linkUsageAtom(organizationId))).data;
  const { ownerName } = useOwnerName();
  const standing = linkStanding(usage);
  if (!usage || standing === null) return null;
  const action = plansAction(usage, place);
  const onPlans = action === null ? null : openPlans[action];
  // Clerk names an organization the relay may not list yet, such as one just made.
  const name = organizationId === null ? "Personal" : (activeName ?? ownerName({ kind: "org", id: organizationId }));
  return (
    <div className="flex flex-col gap-1.5">
      <span className="hidden text-xs text-muted-foreground group-has-[>*+*]/usage:block">{name}</span>
      <TunnelUsageMeter
        used={standing.used}
        limit={standing.limit}
        action={
          onPlans && !standing.full ? (
            <Button variant="ghost-muted" size="xs" onClick={onPlans}>
              Plans
            </Button>
          ) : undefined
        }
      />
      {standing.full ? <TunnelLimitAlert owner={organizationId === null ? "Your account" : name} limit={standing.limit} plansUpTo={standing.plansUpTo} onPlans={onPlans} /> : null}
    </div>
  );
}
