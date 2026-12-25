import type { GitHubJob, WorkflowRun } from "../github/github-client.ts";
import { type JobRecord, toJobRecord } from "./job-record.ts";

type JobSource = {
  // Newest first, each page with an estimate of the runs in the whole window.
  runs(repo: string, since: Date, until: Date): AsyncIterable<{ runs: readonly WorkflowRun[]; total: number }>;
  jobs(repo: string, runId: number): Promise<GitHubJob[]>;
};

type JobStore = {
  lines(): Promise<JobRecord[]>;
  append(records: readonly JobRecord[]): Promise<void>;
};

export type SyncProgress = {
  // Runs in the window: an estimate until every one is listed.
  runs: number;
  // Runs read, whether fetched now or already in the store, and their jobs.
  runsRead: number;
  jobsRead: number;
  added: number;
  // The runs from the newest that were all read, with none between them skipped, and when the
  // oldest of them was created. A sync that stops early can have read others older than these.
  newestRead: number;
  readSince: string | null;
};

type SyncOptions = {
  repo: string;
  since: Date;
  until: Date;
  source: JobSource;
  store: JobStore;
  onProgress?: (progress: SyncProgress) => void;
};

export const DAY_MS = 86_400_000;
// Runs whose jobs are fetched at once. Few, since the rate limit belongs to the whole account.
const RUNS_AT_ONCE = 4;
const attemptKey = (runId: number, attempt: number) => `${runId}:${attempt}`;

// Copies jobs from GitHub to the store, newest run first, a few runs at once. Each run is appended
// as soon as it's read, and a later sync skips every attempt already stored whole, so one that
// stops early resumes with no gap. A rerun has a new attempt number, which is how it gets fetched
// again. It throws what stopped it after the runs already being read are stored.
export async function syncJobs({ repo, since, until, source, store, onProgress = () => {} }: SyncOptions) {
  const jobIds = new Set<number>();
  const attempts = new Set<string>();
  // Per run: the jobs recorded, every attempt's, and how many GitHub listed. Fewer means a write
  // was cut short, whichever attempt it was writing.
  const recordedRuns = new Map<number, { recorded: number; listed: number }>();
  const remember = (record: JobRecord) => {
    jobIds.add(record.jobId);
    attempts.add(attemptKey(record.runId, record.attempt));
    const run = recordedRuns.get(record.runId) ?? { recorded: 0, listed: 0 };
    recordedRuns.set(record.runId, { recorded: run.recorded + 1, listed: Math.max(run.listed, record.runJobs ?? 0) });
  };
  for (const record of await store.lines()) if (!jobIds.has(record.jobId)) remember(record);

  const isRecorded = (runId: number, attempt: number) => {
    const counts = recordedRuns.get(runId);
    return attempts.has(attemptKey(runId, attempt)) && counts !== undefined && counts.recorded >= counts.listed;
  };

  const progress: SyncProgress = { runs: 0, runsRead: 0, jobsRead: 0, added: 0, newestRead: 0, readSince: null };
  // Listed runs in order, and how many from the newest have all been read.
  const listed: { createdAt: string; read: boolean }[] = [];
  let unbroken = 0;

  const finish = (index: number, jobs: number) => {
    listed[index]!.read = true;
    while (listed[unbroken]?.read) unbroken++;
    progress.newestRead = unbroken;
    progress.readSince = listed[unbroken - 1]?.createdAt ?? null;
    progress.runsRead++;
    progress.jobsRead += jobs;
    onProgress({ ...progress });
  };

  const readRun = async (run: WorkflowRun, index: number) => {
    // One job per ID: a job listed twice would be stored twice and its run would never add up.
    const jobs = [...new Map((await source.jobs(repo, run.id)).map((job) => [job.id, job])).values()];
    // A rerun can start after the run was listed. Records never change, so wait until it ends.
    if (jobs.some((job) => job.conclusion === null)) return finish(index, 0);

    const fresh = jobs.filter((job) => !jobIds.has(job.id)).map((job) => toJobRecord(repo, job, jobs.length, run.run_number));
    await store.append(fresh);
    for (const record of fresh) remember(record);
    progress.added += fresh.length;
    finish(index, jobs.length);
  };

  const reading = new Set<Promise<void>>();
  let stopped: { error: unknown } | null = null;
  try {
    for await (const page of source.runs(repo, since, until)) {
      progress.runs = page.total;
      for (const run of page.runs) {
        const index = listed.push({ createdAt: run.created_at, read: false }) - 1;
        if (isRecorded(run.id, run.run_attempt)) {
          finish(index, recordedRuns.get(run.id)?.recorded ?? 0);
          continue;
        }
        // A run waiting for someone to approve it, as a fork's pull request does, has no jobs yet.
        // Once approved it ends again, and is read then.
        if (run.conclusion === "action_required") {
          finish(index, 0);
          continue;
        }
        while (reading.size >= RUNS_AT_ONCE && !stopped) await Promise.race(reading);
        if (stopped) break;
        const task: Promise<void> = readRun(run, index)
          .catch((error: unknown) => void (stopped ??= { error }))
          .finally(() => reading.delete(task));
        reading.add(task);
      }
      if (stopped) break;
    }
    if (!stopped) progress.runs = listed.length;
  } catch (error) {
    stopped ??= { error };
  }
  await Promise.all(reading);
  if (stopped) throw stopped.error;
  return progress;
}
