import * as Schema from "effect/Schema";

// A job GitHub has queued for one of this machine's runner labels. The names are the repo's own
// text, so clients show them as plain text, and the URL only when it's a github.com page.
export const WaitingJob = Schema.Struct({
  repo: Schema.String,
  workflow: Schema.NullOr(Schema.String),
  job: Schema.String,
  label: Schema.String,
  since: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type WaitingJob = typeof WaitingJob.Type;

// Where a job or a step stands, as GitHub tells it. `other` ended without passing or failing: it was
// skipped or cancelled.
export const RunningState = Schema.Literals(["waiting", "running", "passed", "failed", "other"]);
export type RunningState = typeof RunningState.Type;

// One step of a running job. `usualMs` is the step's typical time in this machine's job history, or
// null when it has none. The name is the repo's own text.
export const RunningStep = Schema.Struct({
  name: Schema.String,
  state: RunningState,
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  usualMs: Schema.NullOr(Schema.Number),
});
export type RunningStep = typeof RunningStep.Type;

// A job one of this machine's runners is running, as GitHub tells it. `ref` is the pull request,
// "#482", or else the branch. `usualMs` is the job's typical time in this machine's job history,
// or null when it has none.
export const RunningJob = Schema.Struct({
  runner: Schema.String,
  repo: Schema.String,
  workflow: Schema.NullOr(Schema.String),
  job: Schema.String,
  ref: Schema.NullOr(Schema.String),
  since: Schema.String,
  url: Schema.NullOr(Schema.String),
  usualMs: Schema.NullOr(Schema.Number),
  // GitHub's id for the job, its steps, and every job of its run, itself included, wherever each
  // runs. Missing from an older server.
  jobId: Schema.optionalKey(Schema.Number),
  steps: Schema.optionalKey(Schema.Array(RunningStep)),
  run: Schema.optionalKey(Schema.Array(Schema.Struct({ jobId: Schema.Number, job: Schema.String, state: RunningState }))),
});
export type RunningJob = typeof RunningJob.Type;

// What the queue poll knows. `off` hides it: no usable report.env, so no GitHub calls are made.
// `slowed` and `paused` say the token's budget is getting short, and `reason` says why in words.
export const QueueStatus = Schema.Literals(["off", "watching", "slowed", "paused"]);
export type QueueStatus = typeof QueueStatus.Type;

export const QueueView = Schema.Struct({
  status: QueueStatus,
  reason: Schema.NullOr(Schema.String),
  waiting: Schema.Array(WaitingJob),
  // Missing from an older server.
  running: Schema.optionalKey(Schema.Array(RunningJob)),
  // When checking starts again, while paused.
  resumesAt: Schema.NullOr(Schema.String),
  // Repos with job history beyond the ones polled, which are the most recently active, and queued
  // runs beyond the ones looked inside, the longest waiting. Their jobs may be missing.
  reposLeftOut: Schema.Number,
  runsLeftOut: Schema.Number,
  checkedAt: Schema.NullOr(Schema.String),
});
export type QueueView = typeof QueueView.Type;
