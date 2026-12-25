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
// `here` counts runnerbox's runners, `github` GitHub's, and `other` any other runner, such as a rented
// one or another tool's; a server older than `other` counted those as here or GitHub's by label.
export const RepoRuns = Schema.Struct({ repo: Schema.String, here: Schema.Number, github: Schema.Number, other: Schema.optionalKey(Schema.Number) });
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
  // On runnerbox's runners, on GitHub's, and on any other runner (whoRan.ts). A server older than
  // `otherRunnersMs` counted other runners' time in the first two, by the labels jobs asked for.
  ownMachinesMs: Schema.Number,
  githubMachinesMs: Schema.Number,
  otherRunnersMs: Schema.optionalKey(Schema.Number),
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

// One repository's CI over a rolling window, by `runnerbox report`'s rules, for Speed and cost.
// Time is the jobs' own, from start to end, on GitHub's runners (named "GitHub Actions <n>"), on
// runnerbox's, or on other runners, the rest of `totalMs`. GitHub's is priced where its price table
// has the runner; `githubPricedUsd` is null when none of it could be. `ownMachine` says a runnerbox
// runner took one of these jobs, and `upRunning` that `up` runs on this machine now. `readBackTo`
// is how far back the log was read in full, or its oldest job when no read marked it, and
// `isPrivate` whether the repository is, as a read saw.
export const CiSummary = Schema.Struct({
  jobs: Schema.Number,
  failed: Schema.Number,
  totalMs: Schema.Number,
  githubMs: Schema.Number,
  runnerboxMs: Schema.Number,
  githubPricedUsd: NullableNumber,
  githubUnpricedMs: Schema.Number,
  typicalJobMs: NullableNumber,
  typicalWaitMs: NullableNumber,
  passedOnRetry: Schema.Array(Schema.Struct({ workflow: NullableString, job: Schema.String, runnerType: Schema.String, passedOnRetry: Schema.Number, ran: Schema.Number })),
  ownMachine: Schema.Boolean,
  upRunning: Schema.Boolean,
  readBackTo: NullableString,
  isPrivate: Schema.NullOr(Schema.Boolean),
});
export type CiSummary = typeof CiSummary.Type;
