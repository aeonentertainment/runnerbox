import { useAtomValue } from "@effect/atom-react";
import type { Route } from "@runnerbox/client-runtime";
import type { OrgOwner } from "@runnerbox/contracts";
import { answerOf } from "../lib/answer.ts";
import { connectOwnersAtom } from "../state/connect.ts";

// Names whose a Connect link is: "Personal" for the person's own, an organization by the name the
// relay gives it, or by its ID while the relay can't. Names arrive cleaned and bounded.
export function useOwnerName() {
  const owners = answerOf(useAtomValue(connectOwnersAtom)).data?.owners ?? [];
  const ownerName = (organization: OrgOwner | undefined) => (organization === undefined ? "Personal" : (owners.find((choice) => choice.owner.id === organization.id)?.name ?? organization.id));
  // Whose link a route goes through, or null for one that isn't Connect.
  const routeOwner = (route: Route) => (route.kind === "connect" ? ownerName(route.owner) : null);
  return { ownerName, routeOwner };
}
