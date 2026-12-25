import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRun } from "@runnerbox/contracts";
import { flakyJobs } from "./flakyJobs.ts";

const run = (job: string, verdict: JobRun["verdict"]): JobRun => ({ repo: "owner/name", jobId: 1, runId: 1, attempt: 1, workflow: "ci", job, branch: "main", headSha: null, conclusion: verdict ? "failure" : "success", runner: "box", runnerType: "ubuntu-latest", createdAt: "2026-12-24T00:00:00Z", startedAt: null, completedAt: null, durationMs: null, queueMs: null, verdict, starved: false });

test("the jobs that failed and then passed on a retry, the most often first, each out of its runs", () => {
  const runs = [run("test", "flaky"), run("test", "flaky"), run("test", null), run("lint", "flaky"), run("lint", null), run("build", "code"), run("build", null)];
  assert.deepEqual(flakyJobs(runs), [
    { name: "ci / test", flaky: 2, runs: 3 },
    { name: "ci / lint", flaky: 1, runs: 2 },
  ]);
  assert.deepEqual(flakyJobs([run("build", "code")]), []);
});
