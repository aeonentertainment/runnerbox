import { MERGED_SHOWN, type MergedPullRequest, type Review, type ReviewRules } from "@runnerbox/contracts";
import { reviewOf } from "./autoReview.ts";
import { type MergedPull, OWED_MS, owedOf } from "./owedReviews.ts";
import { summaryOf } from "./reviewSummary.ts";

const newestFirst = (reviews: ReadonlyArray<Review>) => reviews.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));

// What merged owing a review, by owedOf, or was reviewed after merging in the week since, newest first.
// `open` names those also listed open, as `owner/name#number`, which the open list shows instead.
export function mergedShown(
  merged: ReadonlyArray<MergedPull>,
  known: { readonly reviews: ReadonlyArray<Review>; readonly since: Readonly<Record<string, string>>; readonly rules: ReviewRules; readonly now: number; readonly open: ReadonlySet<string> },
): MergedPullRequest[] {
  const byHead = Map.groupBy(known.reviews, (review) => JSON.stringify([review.repo, review.headSha, review.base]));
  const byPull = Map.groupBy(known.reviews, (review) => `${review.repo}#${review.number}`);
  const seen = new Set<string>();
  const rows: MergedPullRequest[] = [];
  for (const pull of merged) {
    const key = `${pull.repo}#${pull.number}`;
    const mergedAt = Date.parse(pull.mergedAt);
    if (seen.has(key) || known.open.has(key) || pull.headSha === "" || Number.isNaN(mergedAt)) continue;
    seen.add(key);
    // GitHub's own time, said again in one form, so a client reads only a time there.
    const row = { repo: pull.repo, number: pull.number, title: pull.title, author: pull.author, branch: pull.branch, base: pull.base, headSha: pull.headSha, openedAt: pull.openedAt, mergedAt: new Date(mergedAt).toISOString() };
    const elsewhere = newestFirst(byHead.get(JSON.stringify([pull.repo, pull.headSha, pull.base])) ?? []);
    const review = reviewOf(pull, elsewhere);
    if (review !== undefined) {
      if (review.merged === true && known.now - mergedAt < OWED_MS) rows.push({ ...row, review: summaryOf(review) });
      continue;
    }
    const owes = owedOf(pull, { since: known.since[pull.repo], reviews: newestFirst(byPull.get(key) ?? []), elsewhere, now: known.now, rules: known.rules });
    if (owes !== null) rows.push(owes === "ended" ? { ...row, ended: true } : row);
  }
  return rows.toSorted((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
}

// What still waits on a review first, longest first, then what was reviewed, newest first.
const rank = (row: MergedPullRequest) => (row.ended === true ? 0 : row.review === undefined ? 1 : 2);
const byRank = (a: MergedPullRequest, b: MergedPullRequest) => rank(a) - rank(b) || (rank(a) < 2 ? Date.parse(a.mergedAt) - Date.parse(b.mergedAt) : Date.parse(b.mergedAt) - Date.parse(a.mergedAt));

// At most MERGED_SHOWN for each repository, so a busy one never crowds out a quiet one's, newest merge first.
export const cappedMerged = (rows: ReadonlyArray<MergedPullRequest>) =>
  [...Map.groupBy(rows, (row) => row.repo).values()].flatMap((inRepo) => inRepo.toSorted(byRank).slice(0, MERGED_SHOWN)).toSorted((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
