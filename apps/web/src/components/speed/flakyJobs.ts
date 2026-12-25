import type { JobRun } from "@runnerbox/contracts";
import { jobName } from "../../lib/format.ts";

// The jobs that failed and then passed when retried on the same commit, as `runnerbox report`'s
// "passed on retry" counts them, the most often first: each with how many of its runs did.
export function flakyJobs(runs: ReadonlyArray<JobRun>, most = 5) {
  const byJob = Map.groupBy(runs, (run) => jobName(run));
  return [...byJob]
    .map(([name, each]) => ({ name, flaky: each.filter((run) => run.verdict === "flaky").length, runs: each.length }))
    .filter((job) => job.flaky > 0)
    .toSorted((a, b) => b.flaky - a.flaky || a.name.localeCompare(b.name))
    .slice(0, most);
}
