import { linkOrganization } from "@runnerbox/client-runtime";
import type { LinkedEnvironment } from "@runnerbox/contracts";

// Whose links the Connect section meters, each once: the person's own account (null), every
// organization with a link in the list, and the hosted page's active organization in Clerk, which
// may have none yet.
export function usageOwners(environments: ReadonlyArray<Pick<LinkedEnvironment, "owner">>, activeOrganization: string | null): ReadonlyArray<string | null> {
  const organizations = new Set(environments.flatMap((environment) => linkOrganization(environment)?.id ?? []));
  if (activeOrganization !== null) organizations.add(activeOrganization);
  return [null, ...organizations];
}
