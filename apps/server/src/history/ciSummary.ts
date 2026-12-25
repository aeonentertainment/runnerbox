import type { CiSummary } from "@runnerbox/contracts";
import { elapsedMs, type JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { groupWorkflow, percentile, summarizeJobs } from "runnerbox/src/tracking/report.ts";
import { hostedRate } from "./hostedRates.ts";
import { ranOnGitHub, ranOnRunnerbox } from "./whoRan.ts";

// One repository's jobs over a window, by `runnerbox report`'s own rules (summarizeJobs), so the
// app and the report say the same of the same log: jobs that ran, failures, runner time and where
// it went, the jobs that failed and then passed on a retry, and the typical job and wait. GitHub's
// time is priced where its price table has the runner. `ownMachine` says a runnerbox runner took
// one of these jobs.
export function ciSummary(records: readonly JobRecord[]): Omit<CiSummary, "upRunning" | "readBackTo" | "isPrivate"> {
  // Workflows named after each pull request are one, as `report` groups them.
  const jobs = records.map((record) => ({ ...record, workflow: groupWorkflow(record.workflow) }));
  const rows = summarizeJobs(jobs);
  const ran = jobs.filter((job) => job.runner !== null && job.conclusion !== "skipped");
  const time = (job: JobRecord) => elapsedMs(job.startedAt, job.completedAt) ?? 0;
  const sum = (some: readonly JobRecord[]) => some.reduce((total, job) => total + time(job), 0);
  const onGitHub = ran.filter(ranOnGitHub);
  let pricedUsd = 0;
  let unpricedMs = 0;
  for (const job of onGitHub) {
    const rate = hostedRate(job.labels);
    if (rate === null) unpricedMs += time(job);
    else pricedUsd += Math.ceil(time(job) / 60_000) * rate;
  }
  const passed = ran.filter((job) => job.conclusion === "success").map((job) => elapsedMs(job.startedAt, job.completedAt));
  const waits = ran.map((job) => elapsedMs(job.createdAt, job.startedAt));
  return {
    jobs: rows.reduce((total, row) => total + row.ran, 0),
    failed: rows.reduce((total, row) => total + row.failed, 0),
    totalMs: rows.reduce((total, row) => total + row.totalMs, 0),
    githubMs: sum(onGitHub),
    runnerboxMs: sum(ran.filter(ranOnRunnerbox)),
    githubPricedUsd: onGitHub.length > unpricedJobs(onGitHub) ? Math.round(pricedUsd * 100) / 100 : null,
    githubUnpricedMs: unpricedMs,
    typicalJobMs: percentile(passed.filter((ms) => ms !== null), 50),
    typicalWaitMs: percentile(waits.filter((ms) => ms !== null), 50),
    passedOnRetry: rows
      .filter((row) => row.passedOnRetry > 0)
      .map(({ workflow, job, runnerType, passedOnRetry, ran: runs }) => ({ workflow, job, runnerType, passedOnRetry, ran: runs }))
      .toSorted((a, b) => b.passedOnRetry - a.passedOnRetry),
    ownMachine: ran.some(ranOnRunnerbox),
  };
}

const unpricedJobs = (jobs: readonly JobRecord[]) => jobs.filter((job) => hostedRate(job.labels) === null).length;
