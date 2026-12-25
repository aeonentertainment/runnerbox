import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { summarize } from "./summary.ts";

const HOUR = 3_600_000;
const job = (runner: string, hours: number, jobId: number): JobRecord => ({ v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId, runId: jobId, attempt: 1, branch: "main", conclusion: "success", runner, labels: ["linux-box"], createdAt: "2026-12-24T00:00:00Z", startedAt: "2026-12-24T00:00:10Z", completedAt: new Date(Date.parse("2026-12-24T00:00:10Z") + hours * HOUR).toISOString(), steps: [] });

test("time on runners neither runnerbox's nor GitHub's is said apart, and only when there is some", () => {
  const mixed = summarize([job("example-linux-1-1766534400", 2, 1), job("GitHub Actions 4", 1, 2), job("linux-box-x7f2", 3, 3)], [], 7);
  assert.equal(mixed.facts.at(-1), "2 hours on your machines, 1 hour on GitHub's machines, 3 hours on other runners.");
  assert.equal(mixed.otherRunnersMs, 3 * HOUR);
  const plain = summarize([job("example-linux-1-1766534400", 2, 1), job("GitHub Actions 4", 1, 2)], [], 7);
  assert.equal(plain.facts.at(-1), "2 hours on your machines, 1 hour on GitHub's machines.");
});
