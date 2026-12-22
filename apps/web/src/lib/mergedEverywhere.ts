import type { MergedPullRequest, ReviewsView } from "@runnerbox/contracts";

// A merged pull request, the machine whose answer it's shown from, which its review buttons ask, and that answer.
export type MachineMerged = { readonly row: MergedPullRequest; readonly environmentId: string; readonly view: ReviewsView };

const reviewedAt = (row: MergedPullRequest) => (row.review ? Date.parse(row.review.startedAt) : Number.NEGATIVE_INFINITY);

// Every machine's merged pull requests that owe a review or were reviewed after merging, as one
// list matched on repository and number, each from the machine with its newest review, or else
// one that can review, as pullsEverywhere.ts picks. One any machine still lists open, keyed in
// `open` as `owner/name#number`, is left to the open list. Newest merge first.
export function mergedEverywhere(answers: ReadonlyArray<{ readonly environmentId: string; readonly view: ReviewsView | undefined }>, open: ReadonlySet<string>): MachineMerged[] {
  const byPull = new Map<string, MachineMerged[]>();
  for (const { environmentId, view } of answers) {
    if (view === undefined) continue;
    for (const row of view.merged ?? []) {
      const key = `${row.repo}#${row.number}`;
      if (!open.has(key)) byPull.set(key, [...(byPull.get(key) ?? []), { row, environmentId, view }]);
    }
  }
  return [...byPull.values()]
    .map((copies) => copies.toSorted((a, b) => reviewedAt(b.row) - reviewedAt(a.row) || Number(b.view.canReview ?? false) - Number(a.view.canReview ?? false))[0]!)
    .toSorted((a, b) => Date.parse(b.row.mergedAt) - Date.parse(a.row.mergedAt));
}
