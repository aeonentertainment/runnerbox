import { noneReviewed, type ReviewsView } from "@runnerbox/contracts";

// Whether the Repositories page asks which repositories to review, once per machine a session:
// `undecided` until the page has a view to decide from, `ask` while the dialog shows, and
// `settled` for the rest of the session once it's dismissed or any repository has had review on.
export type FirstVisit = "undecided" | "ask" | "settled";

export function nextFirstVisit(previous: FirstVisit, view: Pick<ReviewsView, "app" | "repos" | "canConfigure"> | null): FirstVisit {
  // The open dialog stays until it's closed, so it can say how turning several on went.
  if (previous !== "undecided" || view === null) return previous;
  if (!noneReviewed(view.repos)) return "settled";
  // Not signed in, or the App on no repository: nothing to pick yet, so it's decided later.
  if (view.app === null || view.repos.length === 0) return "undecided";
  return view.canConfigure ? "ask" : "settled";
}
