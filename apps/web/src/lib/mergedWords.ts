import type { MergedPullRequest, PullRequest } from "@runnerbox/contracts";
import { CircleCheck, CircleDashed, CircleX, Loader, type LucideIcon } from "lucide-react";
import type { Standing } from "./pullStanding.ts";

type Said = { readonly icon: LucideIcon; readonly tone: string; readonly words: string; readonly standing: Standing | null };

// Where a merged pull request stands, in the words its review status on GitHub uses: fix counts P1s
// only, since the code is already on its base. For the standing filter, one owed a review or whose
// review didn't finish is unreviewed, and one reviewed with nothing to fix fits none: it merged,
// so it isn't safe to merge.
export function mergedSaid(row: MergedPullRequest): Said {
  const review = row.review;
  if (review === undefined) {
    return row.ended
      ? { icon: CircleDashed, tone: "text-warning", words: "Merged, not reviewed in 7 days", standing: "unreviewed" }
      : { icon: CircleDashed, tone: "text-muted-foreground", words: "Merged, not reviewed yet", standing: "unreviewed" };
  }
  switch (review.state) {
    case "queued":
      return { icon: Loader, tone: "text-foreground", words: "Merged, waiting to review", standing: "going" };
    case "running":
      return { icon: Loader, tone: "text-foreground", words: "Reviewing after merging", standing: "going" };
    case "failed":
      return { icon: CircleDashed, tone: "text-muted-foreground", words: "Review after merging failed", standing: "unreviewed" };
    case "stopped":
      return { icon: CircleDashed, tone: "text-muted-foreground", words: "Review after merging stopped", standing: "unreviewed" };
    case "done":
      return review.p1 > 0
        ? { icon: CircleX, tone: "text-destructive", words: `Reviewed after merging, fix ${review.p1}`, standing: "fix" }
        : { icon: CircleCheck, tone: "text-success", words: "Reviewed after merging, nothing to fix", standing: null };
  }
}

// A merged pull request as the list's row and the opened page show one: its age is since it merged.
export const mergedAsPull = (row: MergedPullRequest): PullRequest => ({
  repo: row.repo,
  number: row.number,
  title: row.title,
  author: row.author,
  branch: row.branch,
  base: row.base,
  headSha: row.headSha,
  draft: false,
  openedAt: row.openedAt,
  updatedAt: row.mergedAt,
  ...(row.review ? { review: row.review } : {}),
});
