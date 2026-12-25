import assert from "node:assert/strict";
import { test } from "node:test";
import type { PullRequest, ReviewSummary } from "@runnerbox/contracts";
import { pullSaid } from "./pullWords.ts";

const head = "a".repeat(40);
const pull = (review: Partial<ReviewSummary>): PullRequest => ({
  repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "fix", base: "main", headSha: head, draft: false, openedAt: "2026-11-15T10:00:00Z", updatedAt: "2026-11-15T10:00:00Z",
  review: { id: "r", state: "done", headSha: head, startedAt: "2026-11-15T10:00:00Z", finishedAt: null, score: 3, impact: "low", p1: 0, p2: 0, ...review },
});

test("a pull request's row counts its findings as its review does", () => {
  assert.equal(pullSaid(pull({ p1: 1, p2: 3 })).words, "1 to fix");
  assert.equal(pullSaid(pull({ p2: 3 })).words, "3 to consider");
});
