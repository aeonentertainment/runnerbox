import type { JobLog } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import type { LogReadError } from "../history/StateLogs.ts";
import * as JobHistory from "../history/JobHistory.ts";
import * as Inbox from "../inbox/Inbox.ts";
import * as FlakyTests from "../flaky/FlakyTests.ts";
import * as JobLogs from "../jobLogs/JobLogs.ts";
import * as Proposals from "../proposals/Proposals.ts";
import * as LauncherLogs from "../runners/LauncherLogs.ts";
import * as Reviews from "../reviews/Reviews.ts";
import * as RunnerState from "../runners/RunnerState.ts";
import * as MachineSetup from "../setup/MachineSetup.ts";
import { RunnerboxToolkit } from "./tools.ts";

// An agent gets the end of a log, where a job fails, and every section's title and errors, so one
// long log doesn't fill its context.
const AGENT_LINES = 300;
const forAgent = (log: JobLog): JobLog => {
  let left = AGENT_LINES;
  let trimmed = false;
  const sections = log.sections
    .toReversed()
    .map((section) => {
      const kept = left > 0 ? section.lines.slice(-left) : [];
      left -= kept.length;
      const dropped = section.lines.slice(0, section.lines.length - kept.length);
      if (dropped.length > 0) trimmed = true;
      return { ...section, lines: [...dropped.filter((line) => line.error), ...kept] };
    })
    .toReversed();
  return { sections, cut: log.cut || trimmed };
};

const toFailure = Effect.mapError((error: LogReadError) => ({ message: error.message }));

// Each tool calls one service method, the same one its RPC calls.
export const layer = RunnerboxToolkit.toLayer(
  Effect.gen(function* () {
    const history = yield* JobHistory.JobHistory;
    const launcher = yield* LauncherLogs.LauncherLogs;
    const inbox = yield* Inbox.Inbox;
    const runners = yield* RunnerState.RunnerState;
    const proposals = yield* Proposals.Proposals;
    const reviews = yield* Reviews.Reviews;
    const jobLogs = yield* JobLogs.JobLogs;
    const flaky = yield* FlakyTests.FlakyTests;
    const setup = yield* MachineSetup.MachineSetup;
    return {
      list_repos: () => history.repos.pipe(toFailure),
      // An agent reads the review items too: it reads JSON, so a kind newer than it is just a word.
      ci_inbox: ({ days }) => inbox.list(days, true, true, true).pipe(toFailure),
      ci_overview: ({ days }) => history.overview(days).pipe(toFailure),
      job_summaries: (input) => history.jobSummaries(input).pipe(toFailure),
      step_comparison: (input) => history.stepComparison(input).pipe(toFailure),
      job_resources: (input) => history.jobResources(input).pipe(Effect.mapError((error) => ({ message: error.message }))),
      list_runs: (input) => history.runs(input).pipe(toFailure),
      weekly_summary: (input) => history.weeklySummary(input).pipe(toFailure),
      launcher_events: ({ days }) => launcher.events(days).pipe(toFailure),
      machine_samples: ({ days, maxPoints }) => launcher.samples(days, maxPoints).pipe(toFailure),
      runner_state: () => runners.current.pipe(toFailure),
      setup_check: () => setup.check,
      cpu_use: () => setup.cpuUse,
      review_insights: ({ days }) => reviews.insights(days).pipe(Effect.mapError((error) => ({ message: error.message }))),
      flaky_tests: ({ days }) => flaky.list(days).pipe(toFailure),
      job_log: ({ repo, jobId }) => jobLogs.read(repo, jobId).pipe(Effect.map(forAgent), Effect.mapError((error) => ({ message: error.message }))),
      install_settings: ({ install }) => proposals.settings(install).pipe(Effect.map(({ ok: _ok, ...settings }) => settings), Effect.mapError((error) => ({ message: error.why }))),
    };
  }),
);
