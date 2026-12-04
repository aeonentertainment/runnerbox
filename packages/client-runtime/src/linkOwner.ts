import type { LinkedEnvironment, OrgOwner } from "@runnerbox/contracts";
import type { Route } from "./environments.ts";

// One machine can be linked through the person's own account and through organizations, so a
// saved environment, keyed by the machine's ID, keeps one Connect route for each of those links.

// The organization a listed link belongs to, or undefined for the person's own, whether the relay
// named the person or, older than owners, named no one.
export const linkOrganization = (linked: Pick<LinkedEnvironment, "owner">): OrgOwner | undefined => (linked.owner?.kind === "org" ? linked.owner : undefined);

// Whether `route` goes through the link `organization` names, or the person's own for undefined.
export const isConnectRouteThrough = (route: Route, organization: OrgOwner | undefined) => route.kind === "connect" && route.owner?.id === organization?.id;
