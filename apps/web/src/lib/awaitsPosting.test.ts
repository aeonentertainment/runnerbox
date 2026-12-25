import assert from "node:assert/strict";
import { test } from "node:test";
import type { Review } from "@runnerbox/contracts";
import { awaitsPosting } from "./awaitsPosting.ts";

const done: Review = { id: "r", repo: "owner/name", number: 7, title: "t", author: "someone", branch: "b", base: "main", headSha: "a".repeat(40), additions: 1, deletions: 0, changedFiles: 1, state: "done", startedAt: "2026-11-15T10:30:00Z", finishedAt: "2026-11-15T10:31:00Z", model: "opus", costUsd: null, filesRead: 0, score: 5, impact: "low", reach: null, verdict: null, findings: [], problem: null };
const posting = { repos: [{ repo: "owner/name", review: true, post: true }] };

test("a finished review is asked about again until it says how its posting went, and only where it posts", () => {
  assert.equal(awaitsPosting(done, posting), true);
  assert.equal(awaitsPosting({ ...done, comment: { id: 1, url: "https://github.com/owner/name/pull/7#issuecomment-1" } }, posting), false);
  assert.equal(awaitsPosting({ ...done, commentProblem: "This review couldn't be posted on the pull request." }, posting), false);
  assert.equal(awaitsPosting(done, { repos: [{ repo: "owner/name", review: true }] }), false);
  assert.equal(awaitsPosting({ ...done, state: "running" }, posting), false);
  // A local model's posts only once the owner turned that on.
  const local: Review = { ...done, local: { model: "example-model" } };
  assert.equal(awaitsPosting(local, posting), false);
  assert.equal(awaitsPosting(local, { ...posting, localPosting: true }), true);
});
