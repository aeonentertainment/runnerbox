import type { Review, ReviewRules } from "@runnerbox/contracts";
import { type ListedPull, reviewOf, whyNotReviewed } from "./autoReview.ts";

// A pull request that merged before the pass reviewed it, at the day's limit, inside the quiet
// minute or while the server was down, is still owed its review. What's owed is worked out each pass
// rather than kept, so a restart loses none: one that merged in the last week, that the pass would
// have reviewed while it was open, and whose head and base have no kept review.

const DAY_MS = 24 * 3_600_000;
// How long a merged pull request waits for one of the day's reviews to free up.
export const OWED_MS = 7 * DAY_MS;
// Merged pull requests are read this far back, a day past OWED_MS, so one whose week ran out while
// the server was down, for less than a day, still gets the status that says it ended unreviewed.
export const MERGED_LOOK_BACK_MS = OWED_MS + DAY_MS;

export type MergedPull = ListedPull & { readonly mergedAt: string };

// `reviews` is the pull request's own kept reviews, and `elsewhere` any kept reviews of its head,
// whichever pull request they ran on. By the rules an open one is reviewed by (autoReview.ts), but
// for the quiet minute: a merged head is pushed to no more. "owed" while its week runs, then
// "ended" for a day, or null when nothing is owed.
export function owedOf(pull: MergedPull, known: { readonly since: string | undefined; readonly reviews: ReadonlyArray<Review>; readonly elsewhere: ReadonlyArray<Review>; readonly now: number; readonly rules: ReviewRules }) {
  if (reviewOf(pull, known.elsewhere) !== undefined) return null;
  const why = whyNotReviewed(pull, known);
  if (why !== null && why !== "settling") return null;
  const age = known.now - Date.parse(pull.mergedAt);
  if (age < OWED_MS) return "owed" as const;
  return age < MERGED_LOOK_BACK_MS ? ("ended" as const) : null;
}
