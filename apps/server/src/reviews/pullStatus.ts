import type { Review, ReviewError } from "@runnerbox/contracts";
import type { NotReviewed } from "./autoReview.ts";

// What the `RunnerBox review / <base>` commit status says on a pull request's head, for each way a
// head on a repository with reviews on can go, so a branch rule that requires it never waits on a
// head nothing will settle, and never passes one the owner would expect reviewed. Descriptions are
// the server's own words, never text from the pull request.
//
// pending: this server settles it on its own, soon, or for a head the day's limit holds back, once
// one of the day's reviews frees up, merged or not, or a week after its merge. success: reviewed
// with nothing to fix, or written by an author the owner's rules skip, the one choice that names who
// may pass unreviewed. failure: a P1 to fix. error: not settled by a review, and nothing will review
// it unless the owner presses Review, on its pull request open or merged. A review of a merged one
// says so in its words.

export type CommitStatus = { readonly state: "pending" | "success" | "failure" | "error"; readonly description: string; readonly url?: string };

// A review's problem when the pull request is too large, which its status names whatever the limit was.
const TOO_LARGE_START = "This pull request changes more than ";
export const tooLarge = (maxChangedLines: number) => `${TOO_LARGE_START}${maxChangedLines.toLocaleString("en-US")} lines outside lockfiles and generated files, which is too much to review well.`;

const ASK = "Review it in RunnerBox";
export const QUEUED: CommitStatus = { state: "pending", description: "Queued behind another review" };
export const REVIEWING: CommitStatus = { state: "pending", description: "Reviewing" };
// A head the pass would review but for the owner's daily limit. It says no review has read it, since
// the next may be a day away, and stays pending: the pass starts one once there's room, and a merge
// doesn't cancel it (owedReviews.ts).
export const dayLimit = (autoPerDay: number): CommitStatus => ({
  state: "pending",
  description: `Not reviewed yet: the day's ${autoPerDay === 1 ? "1 automatic review has" : `${autoPerDay} automatic reviews have`} started. It's reviewed when one frees up, merged or not`,
});
// A merged head the pass would have reviewed while it was open, that no review has read. It waits
// for room under the day's limit, behind the open pull requests and the ones that merged before it,
// for a week, and then ends as an error. A review of it then sets the after-merging words below.
export const OWED: CommitStatus = { state: "pending", description: "Merged before its review. It's reviewed when one of the day's reviews frees up" };
export const OWED_ENDED: CommitStatus = { state: "error", description: `Merged without a review: none freed up in 7 days. ${ASK}` };
export const DIDNT_FINISH: CommitStatus = { state: "error", description: "The review didn't finish" };
// A merged pull request's head usually carries OWED, OWED_ENDED, NO_PULL_REQUEST or
// GONE_WHILE_PENDING by the time it's reviewed. Its review sets these over that. Until its merge is
// MERGED_LOOK_BACK_MS old, the pass also settles the head from that review once it has ended, as it
// does an open one's, so one a restart cut short isn't left pending; after that, nothing does.
const REVIEWING_AFTER_MERGE: CommitStatus = { state: "pending", description: "Reviewing after merging" };
const DIDNT_FINISH_AFTER_MERGE: CommitStatus = { state: "error", description: "The review after merging didn't finish" };
export const reviewing = (review: Review) => (review.merged ? REVIEWING_AFTER_MERGE : REVIEWING);
export const didntFinish = (review: Review) => (review.merged ? DIDNT_FINISH_AFTER_MERGE : DIDNT_FINISH);
// What a pending status this server set becomes once the repository's reviews, posting or status is
// turned off. Not "Not reviewed": it may be a running review's, which then sets its own word.
export const TURNED_OFF: CommitStatus = { state: "error", description: "Not settled: RunnerBox's status was turned off for this repository" };
// What a pending status the pass set becomes once no open pull request has its commit as its head
// into its base: the pull request merged, closed, was pushed to, or its base branch was changed,
// renamed or deleted. Nothing reviews that commit into that base any more, so no review will read it.
export const NO_PULL_REQUEST: CommitStatus = { state: "error", description: "Not reviewed: its pull request merged, closed, or moved to another commit or branch" };
// The same, on a head and base a review has had a word on, whether GitHub took it or not. The review
// may have read it, and its result may or may not have been set and then replaced, so this says only
// what is true either way: the status was pending when the pull request went.
export const GONE_WHILE_PENDING: CommitStatus = { state: "error", description: "Not settled: its pull request merged, closed, or moved to another commit or branch while this was pending" };

// Least favourable first. Two reviews of one head into one base give it the worse of their words,
// and two reasons it wasn't reviewed the better (ReviewStatus.ts).
const ORDER: ReadonlyArray<CommitStatus["state"]> = ["failure", "error", "pending", "success"];
export const worse = (a: CommitStatus, b: CommitStatus) => (ORDER.indexOf(b.state) < ORDER.indexOf(a.state) ? b : a);
export const better = (a: CommitStatus, b: CommitStatus) => (ORDER.indexOf(b.state) > ORDER.indexOf(a.state) ? b : a);

// A head the pass leaves alone. Null where there's no commit to set it on, or the review of it sets its own.
export function skippedStatus(why: NotReviewed): CommitStatus | null {
  switch (why) {
    case "no_commit":
    case "reviewed":
      return null;
    // A draft can't be merged, and the pass looks again once it's ready.
    case "draft":
      return { state: "pending", description: "A draft: waits until it's ready for review" };
    case "settling":
      return { state: "pending", description: "Waiting a minute after the last push" };
    // The owner names the authors to pass, bots among them. A title or label, which whoever opens
    // the pull request writes, never passes it.
    case "author":
      return { state: "success", description: "Not reviewed: the owner's rules skip this author" };
    case "bot":
      return { state: "error", description: `Not reviewed: opened by a bot. ${ASK}` };
    case "title":
    case "label":
      return { state: "error", description: `Not reviewed: the owner's rules skip this ${why}. ${ASK}` };
    // Code from outside the repository is where a review is wanted most, so it's never passed.
    case "fork":
      return { state: "error", description: `Not reviewed: from a fork. ${ASK}` };
    case "push_off":
      return { state: "error", description: `Not reviewed: reviews on push are off. ${ASK}` };
    case "opened_before":
      return { state: "error", description: `Not reviewed: opened before reviews were on. ${ASK}` };
  }
}

// A head the pass wanted reviewed but couldn't start. Null where GitHub didn't answer or the pull
// request closed: there's nothing to set, and the next pass tries again.
export function refusedStatus(reason: ReviewError["reason"]): CommitStatus | null {
  if (reason === "review_running") return { state: "pending", description: "Queued behind this pull request's running review" };
  if (reason === "provider_unavailable") return { state: "error", description: "Not reviewed: Claude Code isn't ready on the server" };
  return null;
}

// What a review that has ended says, or null while it's queued or running.
export function settledStatus(review: Review): CommitStatus | null {
  switch (review.state) {
    case "queued":
    case "running":
      return null;
    case "stopped":
      return { state: "error", description: "The review was stopped" };
    case "failed":
      return review.problem?.startsWith(TOO_LARGE_START) ? { state: "error", description: "Not reviewed: too many changed lines to review well" } : didntFinish(review);
    case "done": {
      const p1 = review.findings.filter((finding) => finding.priority === "P1").length;
      const confidence = review.score === null ? "" : `, confidence ${review.score} of 5`;
      const url = review.comment === undefined ? {} : { url: review.comment.url };
      const said = review.merged ? `Reviewed after merging: ${p1 > 0 ? `fix ${p1}` : "nothing to fix"}` : p1 > 0 ? `Fix ${p1} before merging` : "Nothing to fix before merging";
      return { state: p1 > 0 ? "failure" : "success", description: `${said}${confidence}`, ...url };
    }
  }
}
