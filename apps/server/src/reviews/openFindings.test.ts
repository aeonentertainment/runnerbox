import assert from "node:assert/strict";
import { test } from "node:test";
import { type MemoryRule, MemoryRuleText, notAProblemRule, type Review, type ReviewFinding } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { MAX_EARLIER } from "../mcp/reviewTool.ts";
import { dismissedOn, earlierOpen, MAX_OPEN, openFindings } from "./openFindings.ts";
import { settledStatus } from "./pullStatus.ts";
import { reviewComment } from "./reviewComment.ts";

const finding = (index: number): ReviewFinding => ({ priority: "P2", title: `Finding ${index}`, path: "src/a.ts", startLine: 1, endLine: 1, body: "b", rule: null, code: [] });
const done = (id: string, findings: ReadonlyArray<ReviewFinding>): Review => ({
  id, repo: "owner/name", number: 7, title: "t", author: "a", branch: "b", base: "main", headSha: id.repeat(40), additions: 1, deletions: 0, changedFiles: 1, state: "done",
  startedAt: "2026-11-15T10:30:00Z", finishedAt: "2026-11-15T10:31:00Z", model: "opus", costUsd: null, filesRead: 0, score: 4, impact: "low", reach: null, verdict: null, findings, problem: null,
});

// Each later review is handed nothing new and names nothing fixed.
const next = (id: string, last: Review) => {
  const earlier = earlierOpen(last, () => false, MAX_EARLIER);
  const { findings, unchecked } = openFindings(earlier, [], []);
  return { review: { ...done(id, findings), ...(unchecked > 0 ? { unchecked } : {}) }, shown: earlier.shown.length };
};

test("open findings past the most a reviewer is given stay open, counted, across reviews", () => {
  const second = next("b", done("a", Array.from({ length: MAX_EARLIER + 5 }, (_, index) => finding(index))));
  const third = next("c", second.review);
  assert.deepEqual([second.shown, third.shown, third.review.findings.length, third.review.unchecked], [MAX_EARLIER, MAX_EARLIER, MAX_EARLIER + 5, 5]);
  assert.match(reviewComment(third.review), /^### 105 things to consider\n[\s\S]*5 of the open findings from earlier reviews weren't checked again/);
});

// A rule kept by "Not a problem" on pull request 7, drafted on `finding`.
const notAProblem = (finding: ReviewFinding): MemoryRule => ({ id: "r", text: notAProblemRule(finding), addedAt: "2026-11-15T10:00:00Z", from: { number: 7 } });

test("a finding the owner dismissed stays dismissed when the reviewer reports it again", () => {
  const open = { ...finding(1), priority: "P1" as const };
  const earlier = earlierOpen(done("a", [open]), dismissedOn(7, [notAProblem(open)]), MAX_EARLIER);
  const { findings, dismissed } = openFindings(earlier, [open], []);
  assert.deepEqual([findings, dismissed.map((each) => each.title)], [[], [open.title]]);
  // Reported again in the words it was dismissed in at the first review, with nothing earlier, too.
  assert.deepEqual(openFindings(earlierOpen(undefined, dismissedOn(7, [notAProblem(open)]), MAX_EARLIER), [open], []).findings, []);
});

test("a rule drafted on a P2 doesn't dismiss a P1 of the same title and path", () => {
  const p2 = finding(1);
  const dismisses = dismissedOn(7, [notAProblem(p2)]);
  assert.deepEqual([dismisses(p2), dismisses({ ...p2, priority: "P1" })], [true, false]);
});

test("the rule drafted from the longest finding a reviewer can hand in, or longer, fits in a rule and still dismisses it", () => {
  // 80 and 400 characters are the most the reviewer's tool takes.
  for (const [title, path] of [[80, 400], [2000, 2000]] as const) {
    const longest = { ...finding(1), priority: "P1" as const, title: "t".repeat(title), path: `${"p".repeat(path - 5)}/a.ts` };
    const rule = notAProblemRule(longest);
    assert.deepEqual([Schema.is(MemoryRuleText)(rule), rule.endsWith("/a.ts isn't a problem; don't report it."), dismissedOn(7, [notAProblem(longest)])(longest)], [true, true, true]);
  }
});

test("past the most open findings a review keeps, the P2s go before the P1s and the oldest first, and the summary says how many", () => {
  const p1 = { ...finding(0), title: "Oldest, a P1", priority: "P1" as const };
  const last = done("a", [p1, ...Array.from({ length: MAX_OPEN + 9 }, (_, index) => finding(index + 1))]);
  const { findings, dropped } = openFindings(earlierOpen(last, () => false, MAX_EARLIER), [{ ...finding(9999), title: "New" }], []);
  assert.deepEqual([findings.length, dropped, findings[0]?.title, findings[1]?.title, findings.at(-1)?.title], [MAX_OPEN, 11, "Oldest, a P1", "Finding 12", "New"]);
  const review = { ...done("b", findings), dropped };
  assert.match(reviewComment(review), /^### Fix 1 before merging\n[\s\S]*11 more open findings from earlier reviews were dropped and aren't counted here or in the status/);
  assert.equal(settledStatus(review)?.description, "Fix 1 before merging, confidence 4 of 5");
});
