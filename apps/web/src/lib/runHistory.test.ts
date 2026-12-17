import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRun } from "@runnerbox/contracts";
import { runHistory } from "./runHistory.ts";

const run = (jobId: number, conclusion: string, extra: Partial<JobRun> = {}): JobRun => ({
  repo: "owner/name", jobId, runId: jobId, attempt: 1, workflow: "ci", job: "test", branch: "main", headSha: null, conclusion, runner: "example", runnerType: "example-linux",
  createdAt: "", startedAt: new Date(jobId * 60_000).toISOString(), completedAt: null, durationMs: 1_000, queueMs: 0, verdict: null, starved: false, ...extra,
});
// Newest first, as the server sends them.
const history = (conclusions: ReadonlyArray<string>) => runHistory(conclusions.map((conclusion, index) => run(index + 1, conclusion)).toReversed(), [1]);

test("a check broke at the first of the failures it ends on, once there are two", () => {
  assert.equal(history(["success", "failure", "success", "failure", "failure", "timed_out"])?.brokeAt, 3);
  assert.equal(history(["success", "success", "failure"])?.brokeAt, null);
  assert.equal(history(["success", "failure", "success"])?.brokeAt, null);
  // It never passed in what's known, so nothing says when it broke.
  assert.equal(history(["failure", "failure"])?.brokeAt, null);
});

test("another branch's failures don't say this one broke", () => {
  const other = { branch: "feat/gate" };
  const runs = [run(4, "failure", other), run(3, "failure", other), run(2, "success"), run(1, "success")];
  assert.equal(runHistory(runs, [1])?.brokeAt, null);
  assert.equal(runHistory([run(6, "failure", other), run(5, "failure"), run(4, "failure", other), run(3, "failure"), run(2, "success")], [5])?.brokeAt, 1);
});

test("only the same check's finished runs count, oldest first", () => {
  const runs = [run(4, "success", { job: "build" }), run(3, "cancelled"), run(2, "failure"), run(1, "success")];
  assert.deepEqual(runHistory(runs, [2])?.bars.map((bar) => [bar.run.jobId, bar.failed]), [[1, false], [2, true]]);
  assert.equal(runHistory(runs, [99]), null);
});
