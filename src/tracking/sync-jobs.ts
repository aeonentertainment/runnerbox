import type { GitHubJob, WorkflowRun } from "../github/github-client.ts";
import { type JobRecord, toJobRecord } from "./job-record.ts";

type JobSource = {
  runs(repo: string, day: string): AsyncIterable<WorkflowRun>;
  jobs(repo: string, runId: number): Promise<GitHubJob[]>;
};

type JobStore = {
  lines(): Promise<JobRecord[]>;
  append(records: readonly JobRecord[]): Promise<void>;
};

type SyncOptions = {
  repo: string;
  since: Date;
  until: Date;
  source: JobSource;
  store: JobStore;
  onRunSynced: (added: number) => void;
};

export const DAY_MS = 86_400_000;
const attemptKey = (runId: number, attempt: number) => `${runId}:${attempt}`;

// Copies jobs from GitHub to the store. It appends after every run, so an interrupted sync resumes
// where it stopped. A rerun has a new attempt number, which is how it gets fetched again.
export async function syncJobs({ repo, since, until, source, store, onRunSynced }: SyncOptions) {
  const jobIds = new Set<number>();
  const attempts = new Set<string>();
  // Per run: the jobs recorded, every attempt's, and how many GitHub listed. Fewer means a write
  // was cut short, whichever attempt it was writing.
  const runs = new Map<number, { recorded: number; listed: number }>();
  const remember = (record: JobRecord) => {
    jobIds.add(record.jobId);
    attempts.add(attemptKey(record.runId, record.attempt));
    const run = runs.get(record.runId) ?? { recorded: 0, listed: 0 };
    runs.set(record.runId, { recorded: run.recorded + 1, listed: Math.max(run.listed, record.runJobs ?? 0) });
  };
  for (const record of await store.lines()) if (!jobIds.has(record.jobId)) remember(record);

  const isRecorded = (runId: number, attempt: number) => {
    const counts = runs.get(runId);
    return attempts.has(attemptKey(runId, attempt)) && counts !== undefined && counts.recorded >= counts.listed;
  };
  let added = 0;

  // GitHub caps filtered run lists, so asking one day at a time reaches further back.
  for (let time = startOfDay(since); time <= until.getTime(); time += DAY_MS) {
    const day = new Date(time).toISOString().slice(0, 10);

    for await (const run of source.runs(repo, day)) {
      if (isRecorded(run.id, run.run_attempt)) continue;

      // One job per ID: a job listed twice would be stored twice and its run would never add up.
      const jobs = [...new Map((await source.jobs(repo, run.id)).map((job) => [job.id, job])).values()];
      // A rerun can start after the run was listed. Records never change, so wait until it ends.
      if (jobs.some((job) => job.conclusion === null)) continue;

      const fresh = jobs.filter((job) => !jobIds.has(job.id)).map((job) => toJobRecord(repo, job, jobs.length));
      await store.append(fresh);

      for (const record of fresh) remember(record);
      added += fresh.length;
      onRunSynced(added);
    }
  }

  return added;
}

function startOfDay(date: Date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}
