import assert from "node:assert/strict";
import { test } from "node:test";
import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { MAX_EARLIER } from "../mcp/reviewTool.ts";
import { earlierOpen, openFindings } from "./openFindings.ts";
import { reviewComment } from "./reviewComment.ts";

const finding = (index: number): ReviewFinding => ({ priority: "P2", title: `Finding ${index}`, path: "src/a.ts", startLine: 1, endLine: 1, body: "b", rule: null, code: [] });
const done = (id: string, findings: ReadonlyArray<ReviewFinding>): Review => ({
  id, repo: "owner/name", number: 7, title: "t", author: "a", branch: "b", base: "main", headSha: id.repeat(40), additions: 1, deletions: 0, changedFiles: 1, state: "done",
  startedAt: "2026-11-15T10:30:00Z", finishedAt: "2026-11-15T10:31:00Z", model: "opus", costUsd: null, filesRead: 0, score: 4, impact: "low", reach: null, verdict: null, findings, problem: null,
});

// Each later review is handed nothing new and names nothing fixed.
const next = (id: string, last: Review) => {
  const earlier = earlierOpen(last, [], MAX_EARLIER);
  const { findings, unchecked } = openFindings(earlier, [], []);
  return { review: { ...done(id, findings), ...(unchecked > 0 ? { unchecked } : {}) }, shown: earlier.shown.length };
};

test("open findings past the most a reviewer is given stay open, counted, across reviews", () => {
  const second = next("b", done("a", Array.from({ length: MAX_EARLIER + 5 }, (_, index) => finding(index))));
  const third = next("c", second.review);
  assert.deepEqual([second.shown, third.shown, third.review.findings.length, third.review.unchecked], [MAX_EARLIER, MAX_EARLIER, MAX_EARLIER + 5, 5]);
  assert.match(reviewComment(third.review), /^### 105 things to consider\n[\s\S]*5 of the open findings from earlier reviews weren't checked again/);
});
