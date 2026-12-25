import type { JobRun } from "@runnerbox/contracts";

// A repository's runs as one entry per job, each with its newest run and how many it has, the job
// whose newest run is newest first, so a search for "test" finds the job once rather than every run.
export function runsByJob(runs: ReadonlyArray<JobRun>) {
  const byJob = Map.groupBy(runs, (run) => `${run.repo}\0${run.workflow ?? ""}\0${run.job}`);
  return [...byJob.values()]
    .map((each) => ({ newest: each.reduce((latest, run) => (Date.parse(run.createdAt) > Date.parse(latest.createdAt) ? run : latest)), count: each.length }))
    .toSorted((a, b) => Date.parse(b.newest.createdAt) - Date.parse(a.newest.createdAt));
}
