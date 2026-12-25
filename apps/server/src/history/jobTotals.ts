import { elapsedMs, type JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { durationMs, isFailure, median, present } from "../inbox/jobs.ts";
import { hostedRate } from "./hostedRates.ts";

// What a set of jobs adds up to, for the inbox's headline and the totals by day alike. A job
// counts when it got a runner and wasn't skipped; time is on the owner's machines when the job
// asked for `self-hosted`. Time on GitHub's runners is priced at GitHub's rates where the table
// has its runner, each job rounded up to a minute as GitHub bills, and the rest counted apart.
export function jobTotals(jobs: readonly JobRecord[]) {
  const ran = jobs.filter((job) => job.runner !== null && job.conclusion !== "skipped");
  const time = (own: boolean) =>
    ran.filter((job) => job.labels.includes("self-hosted") === own).reduce((sum, job) => sum + (durationMs(job) ?? 0), 0);
  return {
    jobs: ran.length,
    passed: ran.filter((job) => job.conclusion === "success").length,
    failed: ran.filter(isFailure).length,
    typicalWaitMs: median(ran.map((job) => elapsedMs(job.createdAt, job.startedAt)).filter(present)),
    ownMachinesMs: time(true),
    githubMachinesMs: time(false),
    ...hostedPrice(ran.filter((job) => !job.labels.includes("self-hosted"))),
  };
}

function hostedPrice(jobs: readonly JobRecord[]) {
  let usd = 0;
  let unpricedMs = 0;
  for (const job of jobs) {
    const ms = durationMs(job) ?? 0;
    const rate = hostedRate(job.labels);
    if (rate === null) unpricedMs += ms;
    else usd += Math.ceil(ms / 60_000) * rate;
  }
  return { githubPricedUsd: Math.round(usd * 100) / 100, githubUnpricedMs: unpricedMs };
}
