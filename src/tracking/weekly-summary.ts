import { formatDuration } from "./format-report.ts";
import type { LauncherRow } from "./launcher-summary.ts";
import type { MachineRow } from "./machine-summary.ts";
import { markdownCell as cell, markdownTable as table } from "./markdown-table.ts";
import type { NameField } from "./redactor.ts";
import type { JobSummary } from "./report.ts";

export type WeeklySummary = {
  repo: string;
  since: Date;
  until: Date;
  jobs: JobSummary[];
  launcher: LauncherRow[];
  machines: MachineRow[];
};

const JOB_ROWS = 25;

type Redact = (field: NameField, name: string) => string;

// Replaces the workflow, job and runner names of each row. Numbers and durations stay as they are.
export const redactJobs = (jobs: readonly JobSummary[], redact: Redact): JobSummary[] =>
  jobs.map((row) => ({
    ...row,
    workflow: row.workflow === null ? null : redact("workflow", row.workflow),
    job: redact("job", row.job),
    runnerType: redact("runner", row.runnerType),
  }));

// Replaces every name that can identify a project: repos, workflows, jobs, runners, installs and
// runner kinds. Numbers and durations stay as they are.
export function redactSummary(summary: WeeklySummary, redact: Redact): WeeklySummary {
  return {
    ...summary,
    repo: redact("repo", summary.repo),
    jobs: redactJobs(summary.jobs, redact),
    launcher: summary.launcher.map((row) => ({
      ...row,
      install: redact("install", row.install),
      runnerType: redact("kind", row.runnerType),
    })),
    machines: summary.machines.map((row) => ({ ...row, install: redact("install", row.install) })),
  };
}

const mib = (value: number | null) => (value === null ? "-" : `${value} MiB`);
const count = String;

// Markdown for reading the week at a glance: the slowest jobs, what `up` did, and how close the
// machines came to running out.
export function formatWeeklySummary({ repo, since, until, jobs, launcher, machines }: WeeklySummary) {
  const day = (date: Date) => date.toISOString().slice(0, 10);
  return [
    `# runnerbox summary`,
    "",
    `${cell(repo)}, ${day(since)} to ${day(until)}.`,
    "",
    `## Jobs`,
    "",
    `The ${JOB_ROWS} job and runner pairs that used the most runner time.`,
    "",
    table(
      ["Workflow", "Job", "Runner", "Ran", "Failed", "Passed on retry", "No runner", "P50", "P90", "Queue P50", "Queue P90", "VM low P50", "VM swap P90"],
      jobs.slice(0, JOB_ROWS).map((row) => [
        row.workflow ?? "-",
        row.job,
        row.runnerType,
        count(row.ran),
        count(row.failed),
        count(row.passedOnRetry),
        count(row.noRunner),
        formatDuration(row.p50Ms),
        formatDuration(row.p90Ms),
        formatDuration(row.queueP50Ms),
        formatDuration(row.queueP90Ms),
        mib(row.vmLowP50MiB),
        mib(row.vmSwapP90MiB),
      ]),
    ),
    "",
    `## Launcher`,
    "",
    table(
      ["Install", "Kind", "Runners", "Failed", "Released for memory", "Released for image", "Memory waits", "Wait P90", "Builds", "Failed builds", "Build P50"],
      launcher.map((row) => [
        row.install,
        row.runnerType,
        count(row.runners),
        count(row.failedRunners),
        count(row.releasedForMemory),
        count(row.releasedForImage),
        count(row.memoryWaits),
        formatDuration(row.memoryWaitP90Ms),
        count(row.imageBuilds),
        count(row.failedBuilds),
        formatDuration(row.buildP50Ms),
      ]),
    ),
    "",
    `## Machines`,
    "",
    table(
      ["Install", "Samples", "VM available P10", "VM available min", "VM swap P90", "Host available P10"],
      machines.map((row) => [
        row.install,
        count(row.samples),
        mib(row.vmAvailableP10MiB),
        mib(row.vmAvailableMinMiB),
        mib(row.vmSwapP90MiB),
        mib(row.hostAvailableP10MiB),
      ]),
    ),
    "",
  ].join("\n");
}
