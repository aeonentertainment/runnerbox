import type { PullRequest, Review, ReviewRules, RuleSkip } from "@runnerbox/contracts";
import { cutShort } from "./ReviewStore.ts";

// Which pull requests are reviewed without anyone pressing Review: the fixed reasons here, then the
// owner's rules.

// A pull request as the list has it, with what decides whether it's reviewed unasked.
export type ListedPull = PullRequest & { readonly bot: boolean; readonly fork: boolean; readonly labels: ReadonlyArray<string> };

// A push is reviewed once it has been quiet this long, so a run of pushes gets one review.
export const QUIET_MS = 60_000;
const DAY_MS = 24 * 3_600_000;

// Why a pull request is never reviewed unasked, whatever is pushed to it. Drafts are, when the owner
// says so. A bot's pull request from a fork is a fork's first: code from outside is what matters.
export function skipOf(pull: ListedPull, rules: ReviewRules) {
  if (pull.draft && !rules.drafts) return "draft" as const;
  if (pull.fork) return "fork" as const;
  if (pull.bot) return "bot" as const;
  return null;
}

const lower = (text: string) => text.toLowerCase();

// Which of the owner's rules leaves a pull request alone, if any. Matching ignores case.
export function ruleSkipOf(pull: ListedPull, rules: ReviewRules): RuleSkip | null {
  if (rules.skipAuthors.some((author) => lower(author.trim()) === lower(pull.author))) return "author";
  if (rules.skipTitles.some((words) => words.trim() !== "" && lower(pull.title).includes(lower(words.trim())))) return "title";
  const labels = new Set(pull.labels.map(lower));
  if (rules.skipLabels.some((label) => labels.has(lower(label.trim())))) return "label";
  return null;
}

// Why the pass doesn't review a pull request's head now, or null when it should. Each reason
// settles the head's status its own way (pullStatus.ts).
export type NotReviewed = NonNullable<ReturnType<typeof skipOf>> | RuleSkip | "no_commit" | "reviewed" | "push_off" | "opened_before" | "settling";

// `reviews` of the pull request as it is now: its head, into its base branch, each once, in the
// order given. A pull request moved to another base reads against other code and another brief.
const ofHead = (pull: PullRequest, reviews: ReadonlyArray<Review>) => [...new Map(reviews.filter((review) => review.headSha === pull.headSha && review.base === pull.base).map((review) => [review.id, review])).values()];

// The head's one review, when a restart cut it short: it's run again, once, and the day's limit
// already counted it. A second one cut short is a review like any other.
export const rerunOf = (pull: PullRequest, reviews: ReadonlyArray<Review>) => {
  const [only, ...more] = ofHead(pull, reviews);
  return only !== undefined && more.length === 0 && cutShort(only) ? only : undefined;
};

// The newest of `reviews` that reviewed the pull request as it is now, unless it's to be run again.
export const reviewOf = (pull: PullRequest, reviews: ReadonlyArray<Review>) => (rerunOf(pull, reviews) === undefined ? ofHead(pull, reviews)[0] : undefined);

// `since` is when the owner turned reviews on for the repository, and `reviews` the pull request's
// own. A pull request opened after that is reviewed, and so is every later push or new base. One
// opened before is left alone until the owner reviews it once, so turning a repository on never
// starts a review of everything open. A head and base that have a review, however it ended, aren't
// reviewed again, but for one a restart cut short (rerunOf), and with `onPush` off neither is a new head on a pull request that has one.
export function whyNotReviewed(pull: ListedPull, known: { readonly since: string | undefined; readonly reviews: ReadonlyArray<Review>; readonly now: number; readonly rules: ReviewRules }): NotReviewed | null {
  const skipped = skipOf(pull, known.rules) ?? ruleSkipOf(pull, known.rules);
  if (skipped !== null) return skipped;
  if (pull.headSha === "") return "no_commit";
  if (reviewOf(pull, known.reviews) !== undefined) return "reviewed";
  const retargeted = known.reviews.some((review) => review.headSha === pull.headSha);
  if (!retargeted && !known.rules.onPush && known.reviews.length > 0) return "push_off";
  if (known.reviews.length === 0 && (known.since === undefined || Date.parse(pull.openedAt) <= Date.parse(known.since))) return "opened_before";
  if (known.now - Date.parse(pull.updatedAt) < QUIET_MS) return "settling";
  return null;
}

// The starts still inside the last 24 hours, and whether one more fits under the owner's limit,
// `perDay`. Pressing Review isn't counted or held back.
export function autoBudget(started: ReadonlyArray<string>, now: number, perDay: number) {
  const recent = started.filter((at) => now - Date.parse(at) < DAY_MS);
  return { recent, room: recent.length < perDay };
}
