import type { Review, ReviewRules } from "@runnerbox/contracts";
import { type ListedPull, reviewOf, whyNotReviewed } from "./autoReview.ts";

// A pull request that merged before the pass reviewed it is still owed one, worked out each pass
// rather than kept, so a restart loses none.

const DAY_MS = 24 * 3_600_000;
export const OWED_MS = 7 * DAY_MS;
// A day past OWED_MS, so one whose week ran out during a shorter outage still gets its ending status.
export const MERGED_LOOK_BACK_MS = OWED_MS + DAY_MS;

export type MergedPull = ListedPull & { readonly mergedAt: string };

// By the rules an open one is reviewed by, today's, but for the quiet minute; `elsewhere` is kept
// reviews of its head on any pull request. "owed" for a week after the merge, then "ended" for a day.
export function owedOf(pull: MergedPull, known: { readonly since: string | undefined; readonly reviews: ReadonlyArray<Review>; readonly elsewhere: ReadonlyArray<Review>; readonly now: number; readonly rules: ReviewRules }) {
  if (reviewOf(pull, known.elsewhere) !== undefined) return null;
  const why = whyNotReviewed(pull, known);
  if (why !== null && why !== "settling") return null;
  const age = known.now - Date.parse(pull.mergedAt);
  if (age < OWED_MS) return "owed" as const;
  return age < MERGED_LOOK_BACK_MS ? ("ended" as const) : null;
}

// Owed reviews start only while fewer than half the day's limit, rounded down, have started in 24
// hours, so open ones always have at least the other half; a limit of 1 leaves owed ones none.
// With the limit off there's no half to keep: ReviewWatch then starts them only into an empty queue.
export const owedRoom = (started: number, perDay: number) => started < Math.floor(perDay / 2);
