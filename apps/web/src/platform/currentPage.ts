// The page the tab is on, as an absolute URL on its own origin, for every URL handed to Clerk. A
// path alone isn't safe there: one that starts with `//` reads as another host, which Clerk would
// send the tab to.
export const currentPage = (at: Pick<Location, "origin" | "pathname" | "search"> = location) => `${at.origin}${at.pathname}${at.search}`;
