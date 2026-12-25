import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRun } from "@runnerbox/contracts";
import { runsByJob } from "./runsByJob.ts";

const run = (job: string, runId: number, createdAt: string): JobRun => ({
  repo: "owner/name", jobId: runId, runId, attempt: 1, workflow: "ci", job, branch: "main", headSha: null, conclusion: "success", runner: null, runnerType: "linux",
  createdAt, startedAt: null, completedAt: null, durationMs: null, queueMs: null, verdict: null, starved: false,
});

test("search lists each job once, by its newest run, the most recent job first", () => {
  const grouped = runsByJob([run("test", 1, "2026-12-01T10:00:00Z"), run("lint", 2, "2026-12-01T11:00:00Z"), run("test", 3, "2026-12-01T12:00:00Z")]);
  assert.deepEqual(grouped.map(({ newest, count }) => [newest.job, newest.runId, count]), [["test", 3, 2], ["lint", 2, 1]]);
});
