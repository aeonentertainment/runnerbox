import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { SKIPPED } from "../reviews/links/ReviewLinks.ts";

const DAY_MS = 24 * 60 * 60_000;
const finding = (priority: "P1" | "P2", title: string, path: string, startLine: number): ReviewFinding => ({ priority, title, path, startLine, endLine: startLine + 2, body: "What goes wrong, the case that shows it, and which way to fix it.", rule: null, code: [] });

// Merges fakeGitHub.ts lists closed, hours ago: 42 and 36 owe a review, 35 and 33 were reviewed after
// merging, 28 went a week without one. All but 42 were reviewed at an earlier head while open.
const mergedHead = (number: number) => String(number).padStart(40, "c");
export const MERGED_FIXTURE = [
  { number: 42, title: "Keep the runner list sorted", author: "someone", head: mergedHead(42), opened: 1.5, hours: 1 },
  { number: 36, title: "Show the wait per label", author: "someone", head: mergedHead(36), opened: 24 * 4, hours: 2 },
  { number: 35, title: "Count retries per job", author: "octocat", head: mergedHead(35), opened: 24 * 3, hours: 20 },
  { number: 33, title: "Name runners after their slot", author: "someone", head: mergedHead(33), opened: 24 * 4, hours: 30 },
  { number: 28, title: "Drop the old queue file", author: "someone", head: mergedHead(28), opened: 24 * 9, hours: 24 * 7.3 },
] as const;

// Finished reviews of the fixture's older pull requests over the last two weeks, so Analytics has
// days to draw and findings to list: some fixed by a later push, some still reported, some not yet
// reviewed again, and two reviewed after they merged.
export async function writeReviewHistory(stateDir: string, now: number) {
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
  const review = (number: number, title: string, daysAgo: number, findings: ReadonlyArray<ReviewFinding>, index: number): Review => ({
    id: `history-${number}-${index}`, repo: "owner/name", number, title, author: "someone", branch: `fix/${number}`, base: "main", headSha: String(number * 10 + index).padStart(40, "a"),
    additions: 40, deletions: 12, changedFiles: 3, state: "done", startedAt: at(daysAgo), finishedAt: at(daysAgo - 0.01), model: "opus", costUsd: 0.4, filesRead: 6,
    score: findings.some((each) => each.priority === "P1") ? 3 : findings.length > 0 ? 4 : 5, impact: "medium", reach: "Touches the queue and its callers.", verdict: findings.length > 0 ? "Fix the findings first." : "Safe to merge.", findings, problem: null,
  });
  const pulls: ReadonlyArray<readonly [number, string, ReadonlyArray<readonly [number, ReadonlyArray<ReviewFinding>]>]> = [
    [30, "Cache the runner list", [[12, [finding("P1", "A stale list hides a new runner", "src/runners.ts", 40), finding("P2", "The cache key ignores the label", "src/runners.ts", 18)]], [10, [finding("P1", "A stale list hides a new runner", "src/runners.ts", 42)]], [9, []]]],
    [32, "Retry a failed upload", [[8, [finding("P1", "Retries never back off", "src/upload.ts", 77)]], [6, [finding("P1", "Retries never back off", "src/upload.ts", 77)]]]],
    [34, "Rename the queue states", [[5, []]]],
    [36, "Show the wait per label", [[3, [finding("P2", "A label with no jobs divides by zero", "src/wait.ts", 21)]], [1, []]]],
    [37, "Stream job logs", [[1, [finding("P1", "A closed tab keeps the stream open", "src/logs.ts", 55), finding("P2", "Long lines are cut mid-character", "src/logs.ts", 90)]]]],
    [35, "Count retries per job", [[2, [finding("P2", "A retry of a retry counts twice", "src/retries.ts", 31)]]]],
    [33, "Name runners after their slot", [[3, []]]],
    [28, "Drop the old queue file", [[7.8, []]]],
  ];
  // Reviews after merging, of the head each merged with: 35's found something, 33's didn't.
  const [, , retries, slots] = MERGED_FIXTURE;
  const afterMerge = (merged: (typeof MERGED_FIXTURE)[number], hoursAgo: number, findings: ReadonlyArray<ReviewFinding>): Review => ({
    ...review(merged.number, merged.title, hoursAgo / 24, findings, 9),
    author: merged.author,
    headSha: merged.head,
    merged: true,
    verdict: findings.length > 0 ? "Fix the finding on main." : "Nothing to fix.",
  });
  const late: ReadonlyMap<number, Review> = new Map([
    [retries.number, afterMerge(retries, 18, [finding("P1", "A job retried by hand is never counted", "src/retries.ts", 52)])],
    [slots.number, afterMerge(slots, 28, [])],
  ]);
  // 36's newest review read owner/lib, and wasn't given owner/infra. Neither is linked unless
  // linked under Settings, Repositories.
  // 37's review was checked against issue 29, which it closes, and 21, which it's part of, and its
  // P2 is what 29 asks.
  const readLinked = (each: Review): Review =>
    each.id === "history-36-1"
      ? { ...each, linked: [{ repo: "owner/lib", commit: "4e1c2a9".padEnd(40, "0"), id: 3, public: false }], linkedSkipped: [{ repo: "owner/infra", why: SKIPPED.changed }] }
      : each.id === "history-37-0"
        ? { ...each, issues: { read: [{ number: 29, relation: "closes" }, { number: 21, relation: "part-of" }] }, findings: each.findings.map((one) => (one.priority === "P2" ? { ...one, issue: { number: 29, quote: "A long line wraps between characters, never inside one." } } : one)) }
        : each;
  const dir = join(stateDir, ".server", "reviews", "owner", "name");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const [number, title, runs] of pulls) {
    const reviews = [...[late.get(number)].filter((each) => each !== undefined), ...runs.map(([daysAgo, findings], index) => readLinked(review(number, title, daysAgo, findings, index))).toReversed()];
    await writeFile(join(dir, `${number}.json`), `${JSON.stringify({ v: 1, reviews })}\n`, { mode: 0o600 });
  }
}
