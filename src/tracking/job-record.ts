import { type } from "arktype";
import type { GitHubJob } from "../github/github-client.ts";

// One line of the job log. Bump `v` if the shape changes in a way old lines can't satisfy.
export const JobRecord = type({
  v: "1",
  repo: "string",
  workflow: "string | null",
  job: "string",
  jobId: "number",
  runId: "number",
  // The run's number in its workflow, as GitHub shows it. Optional so older lines still read.
  "runNumber?": "number",
  attempt: "number",
  branch: "string | null",
  // The commit the job ran on. Optional so lines written before it was recorded still read.
  "headSha?": "string",
  // How many jobs GitHub listed for this run, every attempt's, when it was synced, so a sync cut
  // short can tell the run isn't all recorded. Lines written before it have none and count as whole.
  "runJobs?": "number",
  conclusion: "string | null",
  // Null means no machine ever picked the job up, even if GitHub reports start and end times.
  runner: "string | null",
  labels: "string[]",
  createdAt: "string",
  startedAt: "string | null",
  completedAt: "string | null",
  // `startedAt` places a step in its job; lines synced before it was recorded have only `ms`.
  steps: type({ name: "string", conclusion: "string | null", ms: "number | null", "startedAt?": "string" }).array(),
});

export type JobRecord = typeof JobRecord.infer;

export function elapsedMs(start: string | null | undefined, end: string | null | undefined) {
  if (!start || !end) return null;
  const ms = Date.parse(end) - Date.parse(start);
  // Cancelled jobs can end "before" they start, and that time was never really spent.
  return ms < 0 ? null : ms;
}

// Removes records repeated by overlapping syncs. It also removes the copies "re-run failed jobs"
// makes of jobs that already passed: GitHub lists them under the new attempt with a new ID, but
// the original runner and times.
export function distinctJobs(records: readonly JobRecord[]) {
  const byIdentity = new Map<string, JobRecord>();
  for (const record of records) {
    const identity = record.runner
      ? [record.runId, record.workflow, record.job, record.runner, record.startedAt, record.completedAt].join("\0")
      : String(record.jobId);
    if (!byIdentity.has(identity)) byIdentity.set(identity, record);
  }
  return [...byIdentity.values()];
}

export function toJobRecord(repo: string, job: GitHubJob, runJobs: number, runNumber?: number): JobRecord {
  return {
    v: 1,
    repo,
    workflow: job.workflow_name,
    job: job.name,
    jobId: job.id,
    runId: job.run_id,
    ...(runNumber === undefined ? {} : { runNumber }),
    attempt: job.run_attempt,
    branch: job.head_branch,
    ...(job.head_sha ? { headSha: job.head_sha } : {}),
    runJobs,
    conclusion: job.conclusion,
    runner: job.runner_name || null,
    labels: job.labels,
    createdAt: job.created_at,
    startedAt: job.started_at,
    completedAt: job.completed_at,
    steps: (job.steps ?? []).map((step) => ({
      name: step.name,
      conclusion: step.conclusion,
      ms: elapsedMs(step.started_at, step.completed_at),
      ...(step.started_at ? { startedAt: step.started_at } : {}),
    })),
  };
}
