import assert from "node:assert/strict";
import { test } from "node:test";
import type { MergedPullRequest, Review, ReviewFinding } from "@runnerbox/contracts";
import { itemState } from "./itemState.ts";
import { OVERDUE_MS, pausedItem, reviewItems } from "./reviewItems.ts";
import { pausedAfter, pausedSaid } from "../reviews/accountPause.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const MINUTE = 60_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const merged = (number: number, mergedAgo: number, change: Partial<MergedPullRequest> = {}): MergedPullRequest => ({
  repo: "owner/name", number, title: `Change ${number}`, author: "someone", branch: `fix/${number}`, base: "main", headSha: String(number).padStart(40, "c"), openedAt: ago(mergedAgo + 60 * MINUTE), mergedAt: ago(mergedAgo), ...change,
});
const finding = (priority: "P1" | "P2", title: string): ReviewFinding => ({ priority, title, path: "src/queue.ts", startLine: 3, endLine: 5, body: "", rule: null, code: [] });
const late = (number: number, finishedAgo: number, findings: ReadonlyArray<ReviewFinding>): Review => ({
  id: `r-${number}-${finishedAgo}`, repo: "owner/name", number, title: `Change ${number}`, author: "someone", branch: `fix/${number}`, base: "main", headSha: "c".repeat(40), additions: 1, deletions: 1, changedFiles: 1,
  state: "done", startedAt: ago(finishedAgo + MINUTE), finishedAt: ago(finishedAgo), model: "opus", costUsd: null, filesRead: 0, score: 3, impact: "low", reach: null, verdict: null, findings, problem: null, merged: true,
});
const items = (input: Partial<Parameters<typeof reviewItems>[0]>) => reviewItems({ merged: [], kept: [], memory: [], now: NOW, days: 7, ...input });

test("a merge waiting its turn for a review raises nothing; one still owed past 2 hours, or past its week, raises one item for its repository", () => {
  assert.deepEqual(items({ merged: [merged(5, 10 * MINUTE), merged(6, OVERDUE_MS - MINUTE)] }), []);
  // One already reviewed after merging isn't owed, whatever its age.
  const reviewed = merged(4, 5 * OVERDUE_MS, { review: { id: "r", state: "running", headSha: "c".repeat(40), startedAt: ago(MINUTE), finishedAt: null, score: null, impact: null, p1: 0, p2: 0 } });
  const [owed, ...rest] = items({ merged: [merged(5, 10 * MINUTE), merged(7, OVERDUE_MS + MINUTE), merged(8, 8 * 24 * 60 * MINUTE, { ended: true }), reviewed, merged(9, 3 * OVERDUE_MS, { repo: "owner/other" })] });
  assert.deepEqual(rest.map((item) => item.id), ["unreviewed_merges:owner/other"]);
  assert.equal(owed?.id, "unreviewed_merges:owner/name");
  assert.deepEqual(owed?.pulls?.map((pull) => pull.number), [8, 7]);
  assert.equal(owed?.title, "2 pull requests merged on owner/name without a review");
  assert.equal(owed?.happened, "#7 waited over 2 hours. #8 went 7 days, so only Review reviews it now.");
  assert.match(owed?.action ?? "", /raise the daily limit/);
  // With the daily limit off there's none to raise: they're reviewed in turn.
  const [inTurn] = items({ merged: [merged(7, OVERDUE_MS + MINUTE)], unlimited: true });
  assert.deepEqual([inTurn?.why, inTurn?.action], ["Reviews after merging run one at a time, after open pull requests.", "They're reviewed in turn, or press Review on each for sooner."]);
  // With nothing left waiting its turn, a higher limit wouldn't help, so it isn't offered.
  const [past] = items({ merged: [merged(8, 8 * 24 * 60 * MINUTE, { ended: true })] });
  assert.equal(past?.action, "Press Review on each.");
  // However many, all are counted: the view's cap never reaches the inbox.
  const many = Array.from({ length: 83 }, (_, index) => merged(200 + index, OVERDUE_MS + index * MINUTE));
  assert.equal(items({ merged: many })[0]?.title, "83 pull requests merged on owner/name without a review");
  assert.equal(owed?.at, new Date(NOW - OVERDUE_MS - MINUTE + OVERDUE_MS).toISOString());
});

test("a P1 a review after merging found stays until every one is said not to be a problem or a newer review after merging finds none, and only inside the window", () => {
  const both = [finding("P1", "A gone runner keeps its job"), finding("P1", "The wait never ends")];
  assert.deepEqual(items({ kept: [late(4, 60 * MINUTE, [finding("P2", "A slow sort")])] }), []);
  const [item] = items({ kept: [late(4, 60 * MINUTE, both)] });
  assert.equal(item?.id, "late_finding:owner/name#4");
  assert.equal(item?.title, "A review after merging found 2 to fix in owner/name #4");
  const rule = (title: string, from = 4) => ({ id: title, text: `"${title}" (P1) in src/queue.ts isn't a problem; don't report it.`, addedAt: ago(0), from: { number: from } });
  // A rule kept from another pull request is only told to the reviewer; it dismisses nothing here.
  assert.equal(items({ kept: [late(4, 60 * MINUTE, both)], memory: [{ repo: "owner/name", rules: [rule("A gone runner keeps its job", 9), rule("The wait never ends", 9)] }] })[0]?.title, "A review after merging found 2 to fix in owner/name #4");
  assert.equal(items({ kept: [late(4, 60 * MINUTE, both)], memory: [{ repo: "owner/name", rules: [rule("A gone runner keeps its job")] }] })[0]?.title, "A review after merging found 1 to fix in owner/name #4");
  assert.deepEqual(items({ kept: [late(4, 60 * MINUTE, both)], memory: [{ repo: "owner/name", rules: [rule("A gone runner keeps its job"), rule("The wait never ends")] }] }), []);
  assert.deepEqual(items({ kept: [late(4, 60 * MINUTE, both), late(4, MINUTE, [])] }), []);
  assert.deepEqual(items({ kept: [late(4, 8 * 24 * 60 * MINUTE, both)] }), []);
  // A local model's newer review carries the P1s it didn't check, so they stay open.
  assert.equal(items({ kept: [late(4, 60 * MINUTE, both), { ...late(4, MINUTE, []), local: { model: "example-model" }, carried: both }] })[0]?.title, "A review after merging found 2 to fix in owner/name #4");
});

test("a settled review item comes back when a newer review after merging finds a P1 again", () => {
  const settledAt = ago(30 * MINUTE);
  const stored = { settledOverride: "settled" as const, settledAt, unsettledAt: null, snoozedUntil: null, snoozedAt: null, seenAt: settledAt };
  const [before] = items({ kept: [late(4, 60 * MINUTE, [finding("P1", "A gone runner keeps its job")])] });
  const [again] = items({ kept: [late(4, 60 * MINUTE, [finding("P1", "A gone runner keeps its job")]), late(4, 10 * MINUTE, [finding("P1", "A gone runner keeps its job")])] });
  assert.equal(before && itemState(stored, before, NOW).status, "settled");
  assert.equal(again && itemState(stored, again, NOW).status, "active");
});

test("two pull requests of one head into one base are one late item, from the newest review of that code, as the view reads it", () => {
  const p1 = [finding("P1", "A gone runner keeps its job")];
  // The first merge's review found a P1, and the second's, of the same code, found none.
  assert.deepEqual(items({ kept: [late(4, 60 * MINUTE, p1), late(5, 10 * MINUTE, [])] }), []);
  assert.deepEqual(items({ kept: [late(4, 60 * MINUTE, p1), late(5, 10 * MINUTE, p1)] }).map((item) => item.id), ["late_finding:owner/name#5"]);
  // A newer review of that code still going: the view says it's being reviewed, and so the inbox waits.
  assert.deepEqual(items({ kept: [late(4, 60 * MINUTE, p1), { ...late(5, 0, []), state: "running", finishedAt: null }] }), []);
});

test("merges owed a review while the Claude account can't be used say that's why, not the day's limit", () => {
  const paused = "Reviews are paused: the server's Claude account has a billing problem. Check its billing. Or pick another account under Settings, Reviews.";
  const [owed] = items({ merged: [merged(7, OVERDUE_MS + MINUTE)], paused });
  assert.deepEqual([owed?.why, owed?.action], [paused, "They're reviewed once the account works, or press Review on each then."]);
});

test("reviews paused on the Claude account are one item, in the notice's words, known by when they paused across its tries", () => {
  const first = pausedAfter(null, { kind: "billing", resetsAt: null }, "account", NOW - 30 * MINUTE, 0);
  const item = pausedItem(pausedAfter(first, { kind: "billing", resetsAt: null }, "account", NOW, 60_000));
  assert.deepEqual([item.id, item.kind, item.group, item.at], [`reviews_paused:${ago(30 * MINUTE)}`, "reviews_paused", "needs_you", ago(30 * MINUTE)]);
  assert.equal(pausedItem(first).id, item.id);
  // A pause after one ended is a new item, which a device announces again.
  assert.notEqual(pausedItem(pausedAfter(null, { kind: "billing", resetsAt: null }, "account", NOW, 60_000)).id, item.id);
  // The same sentences the Pull requests page's notice shows, split into what happened and what to do.
  assert.equal(`Reviews are paused: ${item.happened.charAt(0).toLowerCase()}${item.happened.slice(1)} ${item.action}`, pausedSaid(first.problem));
});
