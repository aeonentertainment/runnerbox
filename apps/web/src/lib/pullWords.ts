import { mayClear, type PullRequest } from "@runnerbox/contracts";
import { CircleCheck, CircleDashed, CircleX, Loader, type LucideIcon } from "lucide-react";
import { formatAge } from "./format.ts";
import { hasFindings, type Standing, standingOf } from "./pullStanding.ts";
import { skippedByWords, skippedWords } from "./reviewWords.ts";

const MARK: Record<Standing, { readonly icon: LucideIcon; readonly tone: string }> = {
  fix: { icon: CircleX, tone: "text-destructive" },
  safe: { icon: CircleCheck, tone: "text-success" },
  going: { icon: Loader, tone: "text-foreground" },
  unreviewed: { icon: CircleDashed, tone: "text-muted-foreground" },
};

function words(pull: PullRequest, standing: Standing) {
  const review = pull.review;
  // In the review's own words: only what must be fixed is "to fix", and the rest is to consider.
  if (hasFindings(pull) && review) return review.p1 > 0 ? `${review.p1} to fix` : `${review.p2} to consider`;
  if (standing === "fix") return "A check failed";
  if (standing === "safe") return "Safe to merge";
  if (review?.state === "running") return `Reviewing, ${formatAge(review.startedAt)} in`;
  if (review?.state === "queued") return "Waiting to review";
  if (standing === "going") return "Reviewed, checks running";
  if (review?.state === "failed") return "Review failed";
  // A local model's review gives findings, never an all-clear: with none, it still isn't reviewed.
  if (review?.state === "done" && !mayClear(review) && (pull.headSha === "" || review.headSha === pull.headSha)) return "A local model found nothing";
  if (review?.state === "done") return "New commits since";
  if (review?.state === "stopped") return "Stopped";
  return pull.skipped ? skippedWords[pull.skipped] : pull.skippedBy ? skippedByWords[pull.skippedBy] : "Not reviewed";
}

// What a pull request's review and checks say, in a few words, and the mark that goes with them.
export function pullSaid(pull: PullRequest) {
  const standing = standingOf(pull);
  return { ...MARK[standing], words: words(pull, standing) };
}
