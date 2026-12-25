import type { RepoRuns } from "@runnerbox/contracts";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { ranOnGitHub, ranOnRunnerbox } from "./whoRan.ts";

// How many of each repository's jobs ran on runnerbox's runners, on GitHub's and on any other, by
// the runner's name (whoRan.ts), for the runs bar beside Where CI runs' switch. A job counts as
// `jobTotals` counts it: it got a runner and wasn't skipped.
export function whereRan(jobs: readonly JobRecord[]): ReadonlyArray<RepoRuns> {
  const byRepo = new Map<string, { here: number; github: number; other: number }>();
  for (const job of jobs) {
    if (job.runner === null || job.conclusion === "skipped") continue;
    const counts = byRepo.get(job.repo) ?? { here: 0, github: 0, other: 0 };
    if (ranOnRunnerbox(job)) counts.here += 1;
    else if (ranOnGitHub(job)) counts.github += 1;
    else counts.other += 1;
    byRepo.set(job.repo, counts);
  }
  return [...byRepo].map(([repo, counts]) => ({ repo, ...counts })).toSorted((a, b) => a.repo.localeCompare(b.repo));
}
