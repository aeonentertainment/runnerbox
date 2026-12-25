import * as Schema from "effect/Schema";

export const RepoName = Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/));
// How many days back from now, as the CLI's `--since <days>d` counts them.
export const Days = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90 }));
export const GroupBy = Schema.Literals(["labels", "runner"]);
export type GroupBy = typeof GroupBy.Type;

const NullableNumber = Schema.NullOr(Schema.Number);
const NullableString = Schema.NullOr(Schema.String);

export const JobSummary = Schema.Struct({
  workflow: NullableString,
  job: Schema.String,
  runnerType: Schema.String,
  ran: Schema.Number,
  failed: Schema.Number,
  passedOnRetry: Schema.Number,
  noRunner: Schema.Number,
  p50Ms: NullableNumber,
  p90Ms: NullableNumber,
  queueP50Ms: NullableNumber,
  queueP90Ms: NullableNumber,
  totalMs: Schema.Number,
  vmLowP50MiB: NullableNumber,
  hostLowP50MiB: NullableNumber,
  vmSwapP90MiB: NullableNumber,
});
export type JobSummary = typeof JobSummary.Type;

export const StepComparison = Schema.Struct({
  runnerTypes: Schema.Array(Schema.String),
  steps: Schema.Array(
    Schema.Struct({ name: Schema.String, p50MsByRunnerType: Schema.Record(Schema.String, NullableNumber) }),
  ),
});
export type StepComparison = typeof StepComparison.Type;

// `unconfirmed` is a failure with one attempt on one runner type and nothing pointing at the
// machine, so a re-run is what tells code from flaky.
export const Verdict = Schema.Literals(["code", "flaky", "infra", "unconfirmed"]);
export type Verdict = typeof Verdict.Type;

export const Step = Schema.Struct({ name: Schema.String, conclusion: NullableString, ms: NullableNumber });

// One job attempt, as the run list shows it.
export const JobRun = Schema.Struct({
  repo: Schema.String,
  jobId: Schema.Number,
  runId: Schema.Number,
  // The run's number in its workflow, as GitHub shows it. Missing from jobs synced before it was kept.
  runNumber: Schema.optionalKey(Schema.Number),
  attempt: Schema.Number,
  workflow: NullableString,
  job: Schema.String,
  branch: NullableString,
  headSha: NullableString,
  conclusion: NullableString,
  runner: NullableString,
  runnerType: Schema.String,
  createdAt: Schema.String,
  startedAt: NullableString,
  completedAt: NullableString,
  durationMs: NullableNumber,
  queueMs: NullableNumber,
  verdict: Schema.NullOr(Verdict),
  // Waited for a runner long enough and never got one, rather than being cancelled within minutes.
  starved: Schema.Boolean,
});
export type JobRun = typeof JobRun.Type;

export const LauncherRow = Schema.Struct({
  install: Schema.String,
  runnerType: Schema.String,
  runners: Schema.Number,
  failedRunners: Schema.Number,
  releasedForMemory: Schema.Number,
  releasedForImage: Schema.Number,
  memoryWaits: Schema.Number,
  memoryWaitP90Ms: NullableNumber,
  imageBuilds: Schema.Number,
  failedBuilds: Schema.Number,
  buildP50Ms: NullableNumber,
});
export type LauncherRow = typeof LauncherRow.Type;

export const MachineRow = Schema.Struct({
  install: Schema.String,
  samples: Schema.Number,
  vmAvailableP10MiB: NullableNumber,
  vmAvailableMinMiB: NullableNumber,
  vmSwapP90MiB: NullableNumber,
  hostAvailableP10MiB: NullableNumber,
});
export type MachineRow = typeof MachineRow.Type;

export const WeeklySummary = Schema.Struct({
  repo: Schema.String,
  since: Schema.String,
  until: Schema.String,
  jobs: Schema.Array(JobSummary),
  launcher: Schema.Array(LauncherRow),
  machines: Schema.Array(MachineRow),
});
export type WeeklySummary = typeof WeeklySummary.Type;

// How many of a repository's jobs ran on self-hosted runners, and how many on GitHub's.
export const RepoRuns = Schema.Struct({ repo: Schema.String, here: Schema.Number, github: Schema.Number });
export type RepoRuns = typeof RepoRuns.Type;

// The figures across the top of the inbox, over every repo with a job log.
export const Overview = Schema.Struct({
  repos: Schema.Array(Schema.String),
  jobs: Schema.Number,
  failed: Schema.Number,
  passedOnRetry: Schema.Number,
  noRunner: Schema.Number,
  p50Ms: NullableNumber,
  queueP50Ms: NullableNumber,
});
export type Overview = typeof Overview.Type;

// One UTC date's totals over every repo with a job log, or the one asked for, for the Overview's
// charts. A date with nothing on it is all zeros, and its typical times are null, since nothing ran
// to have one.
export const DayTotals = Schema.Struct({
  // "2026-06-15"
  day: Schema.String,
  jobs: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  typicalWaitMs: NullableNumber,
  ownMachinesMs: Schema.Number,
  githubMachinesMs: Schema.Number,
  // What GitHub's own runners' time would cost at its prices, where its price table has the runner,
  // and the time it doesn't. Missing from a server older than the estimate.
  githubPricedUsd: Schema.optionalKey(Schema.Number),
  githubUnpricedMs: Schema.optionalKey(Schema.Number),
  // Reviews that finished, and how many of them found something to fix.
  reviews: Schema.Number,
  reviewsWithFindings: Schema.Number,
  typicalReviewMs: NullableNumber,
  // What every review started that day cost, including ones that failed or were stopped.
  reviewCostUsd: Schema.Number,
});
export type DayTotals = typeof DayTotals.Type;

// One repository's sync of job history from GitHub. `reading` covers any process reading it now:
// the server, `report`, its timer or `open`. `added` counts what the server's own sync added so far,
// and is null for another process's. `readAt` and `readBackTo` bound what syncs have read in full,
// with no run skipped, and `complete` says that reaches back as far as the server keeps current.
// `problem` is why the server's last read stopped short. `writtenAt` is when a job last went into the
// log, by whichever process, so a page can ask again as another process's read fills it.
export const RepoSync = Schema.Struct({
  repo: Schema.String,
  reading: Schema.Boolean,
  added: Schema.NullOr(Schema.Int),
  writtenAt: NullableString,
  readAt: NullableString,
  readBackTo: NullableString,
  complete: Schema.Boolean,
  problem: NullableString,
  // Whether the repository is private, as the last read that listed a run saw, or null when none
  // has. Missing from a server older than it.
  isPrivate: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});
export type RepoSync = typeof RepoSync.Type;

// What the server's sync of job history is doing. `canRead` says whether it has a token to read
// GitHub with, and `pausedUntil` when it carries on after stopping to leave the hourly limit to
// other tools.
export const HistorySyncView = Schema.Struct({
  canRead: Schema.Boolean,
  pausedUntil: NullableString,
  repos: Schema.Array(RepoSync),
});
export type HistorySyncView = typeof HistorySyncView.Type;
