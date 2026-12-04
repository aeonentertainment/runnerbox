import type { Route } from "./environments.ts";

// Routes are tried by what they are, not when they were added: an address or SSH first, then the
// person's own Connect link, then organizations' links, admin before member and an unknown role
// last, so a member's link never stands in front of one that may do more. Equals keep their order.
const rank = (route: Route) => (route.kind !== "connect" ? 0 : route.owner === undefined ? 1 : route.role === "admin" ? 2 : route.role === "member" ? 3 : 4);

export const orderedRoutes = (routes: ReadonlyArray<Route>) => routes.toSorted((a, b) => rank(a) - rank(b));
