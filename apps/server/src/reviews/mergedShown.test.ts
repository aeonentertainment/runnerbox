import assert from "node:assert/strict";
import { test } from "node:test";
import { MERGED_SHOWN, type MergedPullRequest } from "@runnerbox/contracts";
import { cappedMerged } from "./mergedShown.ts";

const HOUR_MS = 3_600_000;
const NOW = Date.parse("2026-12-20T12:00:00Z");
const row = (repo: string, number: number, hoursAgo: number, change: Partial<MergedPullRequest> = {}): MergedPullRequest => ({
  repo, number, title: `Change ${number}`, author: "someone", branch: `fix/${number}`, base: "main", headSha: "c".repeat(40), openedAt: new Date(NOW - (hoursAgo + 1) * HOUR_MS).toISOString(), mergedAt: new Date(NOW - hoursAgo * HOUR_MS).toISOString(), ...change,
});
const reviewed = { review: { id: "r", state: "done" as const, headSha: "c".repeat(40), startedAt: new Date(NOW).toISOString(), finishedAt: null, score: 5, impact: "low" as const, p1: 0, p2: 0 } };

test("past the cap a busy repository keeps every merge still waiting on a review before those reviewed, and never crowds out a quiet one", () => {
  const busy = [
    ...Array.from({ length: MERGED_SHOWN }, (_, index) => row("owner/name", 1000 + index, index / 100, reviewed)),
    ...Array.from({ length: 20 }, (_, index) => row("owner/name", 100 + index, 50 + index)),
    row("owner/name", 99, 24 * 7.5, { ended: true }),
  ];
  const shown = cappedMerged([...busy, row("owner/other", 5, 100)]);
  const inBusy = shown.filter((each) => each.repo === "owner/name");
  assert.equal(inBusy.length, MERGED_SHOWN);
  assert.equal(inBusy.filter((each) => each.review === undefined).length, 21);
  assert.ok(shown.some((each) => each.repo === "owner/other" && each.number === 5));
  // Shown newest merge first, as before the cap.
  assert.deepEqual(shown.map((each) => each.mergedAt), shown.map((each) => each.mergedAt).toSorted().toReversed());
});
