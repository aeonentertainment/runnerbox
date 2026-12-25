import type { JobMachine } from "./job-machine.ts";
import { elapsedMs, type JobRecord } from "./job-record.ts";

export type JobSummary = {
  workflow: string | null;
  job: string;
  runnerType: string;
  ran: number;
  failed: number;
  passedOnRetry: number;
  noRunner: number;
  p50Ms: number | null;
  p90Ms: number | null;
  // How many jobs that ran have a measured wait, which the two percentiles below are taken over.
  waits: number;
  queueP50Ms: number | null;
  queueP90Ms: number | null;
  // Of the time its jobs spent waiting and running, the part spent waiting, from 0 to 1.
  waitShare: number | null;
  totalMs: number;
  // From samples taken while the group's jobs ran. Null when none were.
  vmLowP50MiB: number | null;
  hostLowP50MiB: number | null;
  vmSwapP90MiB: number | null;
};

// `labels` groups by what jobs asked for. `runner` groups by the runner's name without its trailing
// numbers, which tells two launchers apart when they serve the same label.
export type GroupBy = "labels" | "runner";

// Nearest-rank percentile, so every value reported is a duration a job really had.
export function percentile(values: readonly number[], p: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1] ?? null;
}

// The labels a job asked for name the kind of runner, unlike the runner's own throwaway name.
export function runnerType({ labels }: Pick<JobRecord, "labels">) {
  return labels.filter((label) => label !== "self-hosted").join(",") || "unknown";
}

// runnerbox names runners `<install>-<kind>-<slot>-<epoch seconds>`, and a kind can be all digits,
// so exactly that suffix is removed. Other launchers' names lose every trailing number.
export function runnerGroup(record: JobRecord, by: GroupBy) {
  if (by === "labels") return runnerType(record);
  const { runner } = record;
  if (!runner) return "none";
  return /^(.+)-\d+-\d{10}$/.exec(runner)?.[1] ?? (runner.replace(/([-_ ]\d+)+$/, "") || runner);
}

// Some workflows name each run after its pull request, as "PR #123", which would give every pull
// request rows of its own. They're grouped as one.
export const groupWorkflow = (workflow: string | null) => (workflow !== null && /^PR #\d+$/.test(workflow) ? "PR #N" : workflow);

// A job that never got a machine still has start and end times, so runner is the only proof it ran.
const durationMs = (record: JobRecord) => elapsedMs(record.startedAt, record.completedAt);
const queueMs = (record: JobRecord) => elapsedMs(record.createdAt, record.startedAt);
const present = <T>(value: T | null): value is T => value !== null;

// Added up over the jobs rather than taken per job, so one quick job that waited doesn't speak for all.
function waitShare(ran: readonly JobRecord[]) {
  const times = ran.flatMap((record) => {
    const waited = queueMs(record);
    const ranFor = durationMs(record);
    return waited === null || ranFor === null ? [] : [{ waited, total: waited + ranFor }];
  });
  const total = times.reduce((sum, time) => sum + time.total, 0);
  return total === 0 ? null : times.reduce((sum, time) => sum + time.waited, 0) / total;
}

const isFailure = ({ conclusion }: JobRecord) => conclusion === "failure" || conclusion === "timed_out";

// A job that ended without a runner after less than this was cancelled, usually by a newer push,
// not left waiting for one.
export const STARVED_AFTER_MS = 5 * 60_000;

// Never got a runner, after waiting long enough that it wasn't just cancelled.
export const starved = (record: JobRecord) =>
  record.runner === null && record.conclusion !== "skipped" && (elapsedMs(record.createdAt, record.completedAt) ?? 0) >= STARVED_AFTER_MS;

type SummaryOptions = { by?: GroupBy; machine?: (record: JobRecord) => JobMachine | undefined };

export function summarizeJobs(records: readonly JobRecord[], { by = "labels", machine }: SummaryOptions = {}): JobSummary[] {
  // A job skipped by its `if:` was never meant to run, so it says nothing about runners.
  const considered = records.filter((record) => record.conclusion !== "skipped");
  const groups = Map.groupBy(considered, (record) => `${record.workflow}\0${record.job}\0${runnerGroup(record, by)}`);
  const retried = failuresThatPassedOnRetry(considered, by);

  return [...groups.values()]
    .map((group) => {
      const ran = group.filter((record) => record.runner !== null);
      const passed = ran.filter((record) => record.conclusion === "success");
      const durations = passed.map(durationMs).filter(present);
      const waits = ran.map(queueMs).filter(present);
      const first = group[0]!;
      const machines = machine ? ran.map(machine).filter((found) => found !== undefined) : [];
      const fromMachines = (field: "vmLowMiB" | "hostLowMiB" | "vmSwapPeakMiB", p: number) =>
        percentile(machines.map((found) => found[field]).filter((value) => value !== undefined), p);

      return {
        workflow: first.workflow,
        job: first.job,
        runnerType: runnerGroup(first, by),
        ran: ran.length,
        failed: ran.filter(isFailure).length,
        passedOnRetry: group.filter((record) => retried.has(record.jobId)).length,
        noRunner: group.filter(starved).length,
        p50Ms: percentile(durations, 50),
        p90Ms: percentile(durations, 90),
        waits: waits.length,
        queueP50Ms: percentile(waits, 50),
        queueP90Ms: percentile(waits, 90),
        waitShare: waitShare(ran),
        totalMs: ran.map(durationMs).filter(present).reduce((sum, ms) => sum + ms, 0),
        vmLowP50MiB: fromMachines("vmLowMiB", 50),
        hostLowP50MiB: fromMachines("hostLowMiB", 50),
        vmSwapP90MiB: fromMachines("vmSwapPeakMiB", 90),
      };
    })
    .toSorted((a, b) => b.totalMs - a.totalMs);
}

// Job IDs that failed on a machine and then passed on a later attempt of the same run, matched
// within the group a row shows, so a matrix job that passed on macOS doesn't vouch for Linux.
function failuresThatPassedOnRetry(records: readonly JobRecord[], by: GroupBy) {
  const sameJob = Map.groupBy(records, (record) => `${record.runId}\0${record.workflow}\0${record.job}\0${runnerGroup(record, by)}`);
  const retried = new Set<number>();

  for (const attempts of sameJob.values()) {
    // Two jobs of one name in one attempt, as matrix jobs whose names leave the matrix out, can't
    // be told apart, so neither is said to have recovered.
    if (new Set(attempts.map((record) => record.attempt)).size < attempts.length) continue;
    const lastPass = Math.max(
      0,
      ...attempts.filter((record) => record.conclusion === "success").map((record) => record.attempt),
    );
    for (const record of attempts) {
      if (record.runner !== null && isFailure(record) && record.attempt < lastPass) {
        retried.add(record.jobId);
      }
    }
  }
  return retried;
}

export type StepComparison = {
  runnerTypes: string[];
  steps: { name: string; p50MsByRunnerType: Map<string, number | null> }[];
};

// Median time per step for each runner type, from successful runs of one job. Shows where a job
// spends the extra time on a slower runner.
export function compareSteps(records: readonly JobRecord[], job: string, by: GroupBy = "labels"): StepComparison {
  const passed = records.filter(
    (record) => record.job === job && record.runner !== null && record.conclusion === "success",
  );
  const byType = Map.groupBy(passed, (record) => runnerGroup(record, by));
  const stepNames = [...new Set(passed.flatMap((record) => record.steps.map((step) => step.name)))];

  return {
    runnerTypes: [...byType.keys()],
    steps: stepNames.map((name) => ({
      name,
      p50MsByRunnerType: new Map(
        [...byType].map(([type, group]) => [
          type,
          percentile(
            group
              .flatMap((record) => record.steps)
              .filter((step) => step.name === name && step.conclusion !== "skipped")
              .map((step) => step.ms)
              .filter(present),
            50,
          ),
        ]),
      ),
    })),
  };
}
