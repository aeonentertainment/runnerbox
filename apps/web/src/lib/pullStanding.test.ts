import assert from "node:assert/strict";
import { test } from "node:test";
import type { Check, PullRequest, ReviewSummary } from "@runnerbox/contracts";
import { mergedSaid } from "./mergedWords.ts";
import { standingOf } from "./pullStanding.ts";
import { reviewState } from "./reviewWords.ts";

const head = "a".repeat(40);
const check = (state: Check["state"]): Check => ({ name: "lint", workflow: "ci", state, startedAt: null, durationMs: null });
const pull = (review?: Partial<ReviewSummary>, checks?: ReadonlyArray<Check>): PullRequest => ({
  repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "fix", base: "main", headSha: head, draft: false, openedAt: "2026-11-15T10:00:00Z", updatedAt: "2026-11-15T10:00:00Z",
  ...(review ? { review: { id: "r", state: "done", headSha: head, startedAt: "2026-11-15T10:00:00Z", finishedAt: null, score: 5, impact: "low", p1: 0, p2: 0, ...review } } : {}),
  ...(checks ? { checks } : {}),
});

test("only a finished review of the newest commit says safe to merge or something to fix", () => {
  assert.equal(standingOf(pull({})), "safe");
  assert.equal(standingOf(pull({ p2: 1 })), "fix");
  assert.equal(standingOf(pull({ headSha: "b".repeat(40), p1: 1 })), "unreviewed");
  assert.equal(standingOf(pull({ state: "failed" })), "unreviewed");
  assert.equal(standingOf(pull({ state: "queued" })), "going");
  assert.equal(standingOf(pull()), "unreviewed");
});

test("a clean review isn't safe to merge while a check failed or is still going", () => {
  assert.equal(standingOf(pull({}, [check("passed"), check("failed")])), "fix");
  assert.equal(standingOf(pull(undefined, [check("failed")])), "fix");
  assert.equal(standingOf(pull({}, [check("passed"), check("running")])), "going");
  assert.equal(standingOf(pull({}, [check("passed"), check("skipped")])), "safe");
});

test("a check that shows what happened without deciding never makes a pull request fix or going", () => {
  const shown = (state: Check["state"]): Check => ({ ...check(state), decides: false });
  assert.equal(standingOf(pull({}, [check("passed"), shown("failed"), shown("running")])), "safe");
});

test("a local model's review never makes a pull request safe to merge, though what it found is still to fix", () => {
  assert.equal(standingOf(pull({ local: true })), "unreviewed");
  assert.equal(standingOf(pull({ local: true }, [check("passed")])), "unreviewed");
  assert.equal(standingOf(pull({ local: true, p1: 1 })), "fix");
});

test("a local model's review that found nothing reads as found nothing wherever a review is put in words", () => {
  const found = pull({ local: true }).review!;
  assert.equal(reviewState(found, head), "Found nothing");
  const merged = mergedSaid({ repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "fix", base: "main", headSha: head, openedAt: "2026-11-15T10:00:00Z", mergedAt: "2026-11-15T11:00:00Z", review: found });
  assert.deepEqual([merged.words, merged.standing], ["Merged, a local model found nothing to fix", "unreviewed"]);
});
