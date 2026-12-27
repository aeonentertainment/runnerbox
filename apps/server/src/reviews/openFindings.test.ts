import assert from "node:assert/strict";
import { test } from "node:test";
import { type MemoryRule, MemoryRuleText, notAProblemRule, type Review, type ReviewFinding } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { MAX_EARLIER } from "../mcp/reviewTool.ts";
import { dismissedOn, earlierOpen, findingKey, MAX_OPEN, openFindings } from "./openFindings.ts";
import { settledStatus } from "./pullStatus.ts";
import { reviewComment } from "./reviewComment.ts";

const finding = (title: string, path: string, priority: ReviewFinding["priority"] = "P1"): ReviewFinding => ({ priority, title, path, startLine: 3, endLine: 3, body: "b", rule: null, code: [] });
const open = finding("A waiting job has no label", "src/queue.ts");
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
  const second = next("b", done("a", Array.from({ length: MAX_EARLIER + 5 }, (_, index) => finding(`Finding ${index}`, "src/a.ts", "P2"))));
  const third = next("c", second.review);
  assert.deepEqual([second.shown, third.shown, third.review.findings.length, third.review.unchecked], [MAX_EARLIER, MAX_EARLIER, MAX_EARLIER + 5, 5]);
  assert.match(reviewComment(third.review), /^### 105 things to consider\n[\s\S]*5 of the open findings from earlier reviews weren't checked again/);
});

// A rule kept by "Not a problem" on pull request 7, drafted on `finding`.
const notAProblem = (finding: ReviewFinding): MemoryRule => ({ id: "r", text: notAProblemRule(finding), addedAt: "2026-11-15T10:00:00Z", from: { number: 7 } });

test("a finding the owner dismissed stays dismissed when the reviewer reports it again", () => {
  const earlier = earlierOpen(done("a", [open]), dismissedOn(7, [notAProblem(open)]), MAX_EARLIER);
  const { findings, dismissed } = openFindings(earlier, [{ ...open, earlier: undefined }], []);
  assert.deepEqual([findings, dismissed.map((each) => each.title)], [[], [open.title]]);
  // Reported again in the words it was dismissed in at the first review, with nothing earlier, too.
  assert.deepEqual(openFindings(earlierOpen(undefined, dismissedOn(7, [notAProblem(open)]), MAX_EARLIER), [{ ...open, earlier: undefined }], []).findings, []);
});

test("a dismissal followed by the owner's reason still dismisses, and a rule that only starts alike doesn't", () => {
  const withReason = { ...notAProblem(open), text: `${notAProblemRule(open)} We retry by hand on purpose.` };
  assert.equal(dismissedOn(7, [withReason])(open), true);
  assert.equal(dismissedOn(7, [{ ...withReason, text: `${notAProblemRule(open)}x` }])(open), false);
});

test("a rule drafted on a P2 doesn't dismiss a P1 of the same title and path", () => {
  const p2 = finding("Finding 1", "src/a.ts", "P2");
  const dismisses = dismissedOn(7, [notAProblem(p2)]);
  assert.deepEqual([dismisses(p2), dismisses({ ...p2, priority: "P1" })], [true, false]);
});

test("the rule drafted from the longest finding a reviewer can hand in, or longer, fits in a rule and still dismisses it", () => {
  // 80 and 400 characters are the most the reviewer's tool takes.
  for (const [title, path] of [[80, 400], [2000, 2000]] as const) {
    const longest = finding("t".repeat(title), `${"p".repeat(path - 5)}/a.ts`);
    const rule = notAProblemRule(longest);
    assert.deepEqual([Schema.is(MemoryRuleText)(rule), rule.endsWith("/a.ts isn't a problem; don't report it."), dismissedOn(7, [notAProblem(longest)])(longest)], [true, true, true]);
  }
});

test("past the most open findings a review keeps, the P2s go before the P1s and the oldest first, and the summary says how many", () => {
  const last = done("a", [finding("Oldest, a P1", "src/a.ts"), ...Array.from({ length: MAX_OPEN + 9 }, (_, index) => finding(`Finding ${index + 1}`, "src/a.ts", "P2"))]);
  const { findings, dropped } = openFindings(earlierOpen(last, () => false, MAX_EARLIER), [{ ...finding("New", "src/a.ts", "P2"), earlier: undefined }], []);
  assert.deepEqual([findings.length, dropped, findings[0]?.title, findings[1]?.title, findings.at(-1)?.title], [MAX_OPEN, 11, "Oldest, a P1", "Finding 12", "New"]);
  const review = { ...done("b", findings), dropped };
  assert.match(reviewComment(review), /^### Fix 1 before merging\n[\s\S]*11 more open findings from earlier reviews were dropped and aren't counted here or in the status/);
  assert.equal(settledStatus(review)?.description, "Fix 1 before merging, confidence 4 of 5");
});

// The open findings a review starts from, every one shown to its reviewer.
const shown = (findings: ReadonlyArray<ReviewFinding>) => earlierOpen(done("a", findings), () => false, MAX_EARLIER);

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

test("a finding reported again keeps the marks of the earlier one it is, whether named by its id or reading the same", () => {
  const marked = { ...open, linkedFrom: [2] };
  const earlier = earlierOpen(done("a", [marked]), () => false, MAX_EARLIER);
  const byId = openFindings(earlier, [{ ...open, body: "Reworded.", earlier: "e1" }], []);
  assert.deepEqual(byId.findings.map((each) => each.linkedFrom), [[2]]);
  const byWords = openFindings(earlier, [{ ...open, linkedFrom: [5], earlier: undefined }], []);
  assert.deepEqual(byWords.findings.map((each) => each.linkedFrom?.toSorted()), [[2, 5]]);
});
