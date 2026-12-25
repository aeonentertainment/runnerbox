import type { Check, CheckState } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { elapsedMs, type JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { NAME_CHARS, oneLine } from "./pullRequests.ts";

// A commit's checks: its workflow runs, which decide where it stands, and their jobs, from this
// machine's job history or GitHub's Actions API, which name what passed and what failed.

// One job from either source, with the run and attempt it belongs to.
export type CommitJob = {
  readonly runId: number;
  readonly attempt: number;
  readonly workflow: string | null;
  readonly name: string;
  readonly state: CheckState;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  // False when its run concluded otherwise, so it shows without deciding where the pull request stands.
  readonly decides?: false;
};

// GitHub's replies are outside input: only these fields are read.
const Runs = Schema.Struct({
  total_count: Schema.optionalKey(Schema.Int),
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      run_attempt: Schema.optionalKey(Schema.Int),
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      workflow_id: Schema.optionalKey(Schema.Int),
      event: Schema.optionalKey(Schema.String),
      head_sha: Schema.String,
      status: Schema.NullOr(Schema.String),
      conclusion: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
const Jobs = Schema.Struct({
  total_count: Schema.optionalKey(Schema.Int),
  jobs: Schema.Array(
    Schema.Struct({
      run_id: Schema.Int,
      run_attempt: Schema.optionalKey(Schema.Int),
      workflow_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      name: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      started_at: Schema.NullOr(Schema.String),
      completed_at: Schema.NullOr(Schema.String),
    }),
  ),
});

function stateOf(status: string, conclusion: string | null): CheckState {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "waiting";
  if (conclusion === "success" || conclusion === "neutral") return "passed";
  if (conclusion === "skipped" || conclusion === "cancelled") return conclusion;
  return "failed";
}

// A job history recorded. History holds a run's jobs only once every one of them has ended.
export const jobOfRecord = (record: JobRecord): CommitJob => ({
  runId: record.runId,
  attempt: record.attempt,
  workflow: record.workflow,
  name: record.job,
  state: stateOf("completed", record.conclusion),
  startedAt: record.startedAt,
  completedAt: record.completedAt,
});

// What a workflow run's own status and conclusion say, which is what decides a pull request's
// standing: only success, neutral and skipped pass. A cancelled run hasn't passed, so it fails.
function runStateOf(status: string | null, conclusion: string | null): CheckState {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "waiting";
  if (conclusion === "success" || conclusion === "neutral") return "passed";
  if (conclusion === "skipped") return "skipped";
  return "failed";
}

// `workflowId` and `event` say which runs are one workflow's for one trigger, of which the newest stands.
export type CommitRun = { readonly id: number; readonly attempt: number; readonly headSha: string; readonly workflow: string | null; readonly workflowId: number | null; readonly event: string | null; readonly state: CheckState };

// One page of the runs on a commit and how many it has in all, which a reply may not say, or null
// when the reply isn't a list of them.
export function runsOf(body: unknown): { readonly total: number | null; readonly runs: ReadonlyArray<CommitRun> } | null {
  return Option.match(Schema.decodeUnknownOption(Runs)(body), {
    onNone: () => null,
    onSome: ({ total_count, workflow_runs }) => ({
      total: total_count ?? null,
      runs: workflow_runs.map((run) => ({ id: run.id, attempt: run.run_attempt ?? 1, headSha: run.head_sha, workflow: run.name ?? null, workflowId: run.workflow_id ?? null, event: run.event ?? null, state: runStateOf(run.status, run.conclusion ?? null) })),
    }),
  });
}

// A run is done once its own status says so; its jobs never decide that.
export const runEnded = (run: CommitRun) => run.state === "passed" || run.state === "skipped" || run.state === "failed";

// One page of a run attempt's jobs and how many it has in all, which a reply may not say, or null
// when the reply isn't a list of them.
export function jobsOf(body: unknown): { readonly total: number | null; readonly jobs: ReadonlyArray<CommitJob> } | null {
  return Option.match(Schema.decodeUnknownOption(Jobs)(body), {
    onNone: () => null,
    onSome: ({ total_count, jobs }) => ({
      total: total_count ?? null,
      jobs: jobs.map((job) => ({
        runId: job.run_id,
        attempt: job.run_attempt ?? 1,
        workflow: job.workflow_name ?? null,
        name: job.name,
        state: stateOf(job.status, job.conclusion),
        startedAt: job.started_at,
        completedAt: job.completed_at,
      })),
    }),
  });
}

// The checks to show, in order. Each job is its own: jobs of different runs that share a workflow
// and a name are numbered, never folded into one, so one's failure can't hide behind another's
// pass. Names are whatever a workflow file says, so they're cleaned like a title.
export function checksOf(jobs: ReadonlyArray<CommitJob>): ReadonlyArray<Check> {
  const checks = jobs
    .map((job) => {
      const startedAt = job.state === "waiting" ? null : job.startedAt;
      return {
        name: oneLine(job.name, NAME_CHARS),
        workflow: job.workflow === null ? null : oneLine(job.workflow, NAME_CHARS),
        state: job.state,
        startedAt,
        durationMs: elapsedMs(startedAt, job.completedAt),
        ...(job.decides === false ? { decides: false as const } : {}),
      };
    })
    .toSorted((a, b) => (a.workflow ?? "").localeCompare(b.workflow ?? "") || a.name.localeCompare(b.name));
  const seen = new Map<string, number>();
  return checks.map((check) => {
    const key = `${check.workflow ?? ""}\0${check.name}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? check : { ...check, name: `${check.name} (${count})` };
  });
}
