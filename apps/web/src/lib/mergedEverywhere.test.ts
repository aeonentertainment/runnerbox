import assert from "node:assert/strict";
import { test } from "node:test";
import type { MergedPullRequest, ReviewsView } from "@runnerbox/contracts";
import { mergedEverywhere } from "./mergedEverywhere.ts";

const row = (number: number, change: Partial<MergedPullRequest> = {}): MergedPullRequest => ({
  repo: "owner/name", number, title: "A change", author: "someone", branch: "fix", base: "main", headSha: "a".repeat(40), openedAt: "2026-12-01T10:00:00Z", mergedAt: "2026-12-02T10:00:00Z", ...change,
});
const view = (merged: ReadonlyArray<MergedPullRequest> | undefined): ReviewsView => ({ app: null, repos: [], pulls: [], problem: null, checkedAt: null, canConfigure: true, canReview: true, ...(merged ? { merged } : {}) });

test("a merged pull request from two machines shows once, from the one that reviewed it after merging, and one still open on any machine is left to the open list", () => {
  const reviewed = row(5, { review: { id: "r", state: "done", headSha: "a".repeat(40), startedAt: "2026-12-02T11:00:00Z", finishedAt: null, score: 3, impact: "medium", p1: 1, p2: 0 } });
  const merged = mergedEverywhere(
    [
      { environmentId: "laptop", view: view([row(5), row(6, { mergedAt: "2026-12-03T10:00:00Z" }), row(7)]) },
      { environmentId: "box", view: view([reviewed]) },
      { environmentId: "older", view: view(undefined) },
      { environmentId: "offline", view: undefined },
    ],
    new Set(["owner/name#7"]),
  );
  assert.deepEqual(
    merged.map(({ row, environmentId }) => [row.number, environmentId, row.review?.p1]),
    [
      [6, "laptop", undefined],
      [5, "box", 1],
    ],
  );
});
