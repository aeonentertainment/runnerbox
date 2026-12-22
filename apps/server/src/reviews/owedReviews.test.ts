import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_REVIEW_RULES, type Review } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import type { GitHubReply } from "../github/githubRequest.ts";
import { readMerged } from "./mergedPulls.ts";
import { type MergedPull, owedOf } from "./owedReviews.ts";

const HOUR = 3_600_000;
const now = Date.parse("2026-11-15T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();

test("a merged pull request is owed a review by the rules an open one is reviewed by, until its week runs out", () => {
  const pull: MergedPull = { repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "b", base: "main", headSha: "a".repeat(40), draft: false, openedAt: ago(5), updatedAt: ago(1), mergedAt: ago(1), bot: false, fork: false, labels: [] };
  const known: Parameters<typeof owedOf>[1] = { since: ago(10), reviews: [], elsewhere: [], now, rules: DEFAULT_REVIEW_RULES };
  const owes = (changed: Partial<MergedPull> = {}, more: Partial<typeof known> = {}) => owedOf({ ...pull, ...changed }, { ...known, ...more });
  const review = (changed: Partial<Review>): Review => ({ id: "r0", repo: pull.repo, number: pull.number, title: pull.title, author: pull.author, branch: "b", base: "main", headSha: pull.headSha, additions: 1, deletions: 0, changedFiles: 1, state: "done", startedAt: ago(2), finishedAt: ago(2), model: "opus", costUsd: null, filesRead: 0, score: 5, impact: "low", reach: null, verdict: null, findings: [], problem: null, ...changed });

  assert.equal(owes(), "owed");
  // Merged inside the minute after its last push: a merged head is pushed to no more.
  assert.equal(owes({ updatedAt: new Date(now - 1_000).toISOString(), mergedAt: new Date(now - 1_000).toISOString() }), "owed");
  // A week after the merge it's no longer owed, and a day later it's no longer looked at.
  assert.deepEqual([owes({ mergedAt: ago(7 * 24 - 1) }), owes({ mergedAt: ago(7 * 24 + 1) }), owes({ mergedAt: ago(8 * 24 + 1) })], ["owed", "ended", null]);

  // What the pass would never have reviewed while it was open is never owed.
  assert.deepEqual([owes({ bot: true }), owes({ fork: true }), owes({}, { since: ago(4) }), owes({}, { since: undefined })], [null, null, null, null]);
  assert.deepEqual([owes({}, { rules: { ...DEFAULT_REVIEW_RULES, skipAuthors: ["someone"] } }), owes({}, { rules: { ...DEFAULT_REVIEW_RULES, skipTitles: ["change"] } })], [null, null]);
  // An earlier commit was reviewed: owed with reviews on push, not with them off, as an open one.
  const earlier = review({ headSha: "b".repeat(40) });
  assert.deepEqual([owes({}, { reviews: [earlier] }), owes({}, { reviews: [earlier], rules: { ...DEFAULT_REVIEW_RULES, onPush: false } })], ["owed", null]);
  // Opened before reviews were on, but reviewed once since: owed like any later push.
  assert.equal(owes({}, { since: ago(4), reviews: [earlier] }), "owed");

  // A kept review of its head into its base, however it ended and whichever pull request it ran on, settles it.
  assert.deepEqual([owes({}, { reviews: [review({ state: "failed" })] }), owes({}, { elsewhere: [review({ number: 8, state: "stopped" })] })], [null, null]);
  // One of its head into another base doesn't.
  assert.equal(owes({}, { elsewhere: [review({ number: 8, base: "release" })] }), "owed");
});

// A stand-in for GitHub's list of closed pull requests on owner/name: `pages` of them, each given in
// GitHub's order or as a failure, and the paths asked for.
const lister = (pages: ReadonlyArray<ReadonlyArray<{ readonly number: number; readonly updated: number; readonly merged: number | null }> | "down">) => {
  const asked: string[] = [];
  const get = async (path: string): Promise<GitHubReply> => {
    asked.push(path);
    const page = pages[Number(new URLSearchParams(path.split("?")[1]).get("page")) - 1] ?? [];
    if (page === "down") return { kind: "error", message: "GitHub answered 502", status: 502 };
    const body = page.map(({ number, updated, merged }) => ({ number, title: "A change", user: { login: "someone" }, head: { ref: "b", sha: "a".repeat(40), repo: { full_name: "owner/name" } }, base: { ref: "main" }, created_at: ago(400), updated_at: ago(updated), merged_at: merged === null ? null : ago(merged) }));
    return { kind: "ok", body };
  };
  return { asked, read: (since: number) => Effect.runPromise(readMerged(get, "owner/name", now - since * HOUR)) };
};
// A full page of 100, changed from `from` hours ago on, an hour apart, each merged then; every tenth closed without merging.
const page = (from: number) => Array.from({ length: 100 }, (_, index) => ({ number: 1000 - from - index, updated: from + index, merged: index % 10 === 9 ? null : from + index }));

test("merged pull requests are read until a page reaches back past the look-back, and a read cut short gives only what it has every merge of", async () => {
  // A comment an hour ago moved a pull request merged a month ago to the top: it's read, and left out.
  const moved = lister([[{ number: 1, updated: 1, merged: 700 }, { number: 2, updated: 2, merged: 3 }, { number: 3, updated: 300, merged: 300 }]]);
  assert.deepEqual(await moved.read(192).then(({ pulls, whole }) => [pulls.map((pull) => pull.number), whole]), [[2], true]);
  assert.equal(moved.asked.length, 1);
  assert.match(moved.asked[0] ?? "", /^repos\/owner\/name\/pulls\?state=closed&sort=updated&direction=desc&per_page=100&page=1$/);

  // Full pages go on until one reaches back past the look-back.
  const two = lister([page(0), page(100), page(200)]);
  const read = await two.read(150);
  assert.deepEqual([two.asked.length, read.whole, read.pulls.length, read.pulls.every((pull) => Date.parse(pull.mergedAt) >= now - 150 * HOUR)], [2, true, 136, true]);

  // A page GitHub doesn't give: only what merged after the last change read before it.
  const down = lister([page(0), "down"]);
  const cut = await down.read(150);
  assert.deepEqual([cut.whole, cut.failed, cut.pulls.length, Math.min(...cut.pulls.map((pull) => now - Date.parse(pull.mergedAt))) >= 0, Math.max(...cut.pulls.map((pull) => (now - Date.parse(pull.mergedAt)) / HOUR))], [false, true, 90, true, 98]);
  // None at all when the first isn't given.
  assert.deepEqual(await lister(["down"]).read(150), { pulls: [], whole: false, failed: true });
  // Ten full pages that don't reach back far enough: cut short there.
  const busy = lister(Array.from({ length: 11 }, (_, index) => page(index * 100)));
  const capped = await busy.read(2000);
  assert.deepEqual([busy.asked.length, capped.whole, capped.failed, capped.pulls.length], [10, false, false, 900]);
});
