import assert from "node:assert/strict";
import { test } from "node:test";
import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { MAX_EARLIER } from "../mcp/reviewTool.ts";
import { earlierOpen, findingKey, openFindings } from "./openFindings.ts";
import { reviewComment } from "./reviewComment.ts";

const finding = (title: string, path: string, priority: ReviewFinding["priority"] = "P1"): ReviewFinding => ({ priority, title, path, startLine: 3, endLine: 3, body: "b", rule: null, code: [] });
const open = finding("A waiting job has no label", "src/queue.ts");
// The open findings a review starts from, every one shown to its reviewer.
const shown = (findings: ReadonlyArray<ReviewFinding>) => ({ open: findings, shown: findings });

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
  const second = next("b", done("a", Array.from({ length: MAX_EARLIER + 5 }, (_, index) => finding(`Finding ${index}`, "src/a.ts", "P2"))));
  const third = next("c", second.review);
  assert.deepEqual([second.shown, third.shown, third.review.findings.length, third.review.unchecked], [MAX_EARLIER, MAX_EARLIER, MAX_EARLIER + 5, 5]);
  assert.match(reviewComment(third.review), /^### 105 things to consider\n[\s\S]*5 of the open findings from earlier reviews weren't checked again/);
});

test("a finding in another file that names an earlier one is a new finding, and the earlier one stays open", () => {
  const other = { ...finding("Tokens leak in logs", "src/log.ts"), earlier: "E1" };
  const { findings, fixed } = openFindings(shown([open]), [other], []);
  assert.deepEqual([findings.map(findingKey), fixed], [[findingKey(open), "P1\nsrc/log.ts\nTokens leak in logs"], []]);
});

test("of two findings naming the same earlier one, only the first is it; the second is new", () => {
  const { findings } = openFindings(shown([open]), [{ ...finding("Labels crash", "src/queue.ts"), earlier: "E1" }, { ...finding("Labels are empty", "src/queue.ts"), earlier: "E1" }], []);
  assert.deepEqual(findings.map((each) => [each.title, findingKey(each)]), [
    ["Labels crash", findingKey(open)],
    ["Labels are empty", "P1\nsrc/queue.ts\nLabels are empty"],
  ]);
});
