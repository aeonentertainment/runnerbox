import { elapsedMs, type JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { durationMs, isFailure, median, present } from "../inbox/jobs.ts";
import { ranOnGitHub, ranOnRunnerbox } from "./whoRan.ts";

// What a set of jobs adds up to, for the inbox's headline and the totals by day alike. A job
// counts when it got a runner and wasn't skipped; its time is on the owner's machines when
// runnerbox's runner ran it, GitHub's when GitHub's did, and another runner's otherwise, whatever
// labels it asked for (whoRan.ts).
export function jobTotals(jobs: readonly JobRecord[]) {
  const ran = jobs.filter((job) => job.runner !== null && job.conclusion !== "skipped");
  const time = (ranOn: (job: JobRecord) => boolean) => ran.filter(ranOn).reduce((sum, job) => sum + (durationMs(job) ?? 0), 0);
  return {
    jobs: ran.length,
    passed: ran.filter((job) => job.conclusion === "success").length,
    failed: ran.filter(isFailure).length,
    typicalWaitMs: median(ran.map((job) => elapsedMs(job.createdAt, job.startedAt)).filter(present)),
    ownMachinesMs: time(ranOnRunnerbox),
    githubMachinesMs: time(ranOnGitHub),
    otherRunnersMs: time((job) => !ranOnRunnerbox(job) && !ranOnGitHub(job)),
  };
}

