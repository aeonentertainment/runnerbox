import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { summarizeJobs } from "runnerbox/src/tracking/report.ts";
import { ciSummary } from "./ciSummary.ts";

const MINUTE = 60_000;
const at = Date.parse("2026-12-24T00:00:00Z");
let next = 1;
const job = (fields: Partial<JobRecord> & { readonly minutes?: number; readonly offset?: number }): JobRecord => {
  const start = at + (fields.offset ?? 0) * MINUTE;
  const { minutes = 1, offset: _offset, ...rest } = fields;
  return { v: 1, repo: "owner/name", workflow: "ci", job: "test", jobId: next++, runId: next, attempt: 1, branch: "main", conclusion: "success", runner: "GitHub Actions 12", labels: ["ubuntu-latest"], createdAt: new Date(start - 10_000).toISOString(), startedAt: new Date(start).toISOString(), completedAt: new Date(start + minutes * MINUTE).toISOString(), steps: [], ...rest };
};

// A log with each shape that trips a count: a matrix on three systems, a cancelled job that ran, a
// skipped one, one cancelled before a runner, a real retry, a push failure beside a pull request's
// pass, matrix twins under one name, a job on a label of its own and one on runnerbox's runner.
const log = [
  job({ job: "test (ubuntu)" }),
  job({ job: "test (macos)", labels: ["macos-15"], runner: "GitHub Actions 13", minutes: 2 }),
  job({ job: "test (windows)", labels: ["windows-latest"], runner: "GitHub Actions 14", minutes: 3 }),
  job({ job: "lint", conclusion: "cancelled" }),
  job({ job: "deploy", conclusion: "skipped", runner: null }),
  job({ job: "lint", conclusion: "cancelled", runner: null }),
  job({ job: "retry", runId: 500, conclusion: "failure" }),
  job({ job: "retry", runId: 500, attempt: 2, offset: 30 }),
  job({ job: "push-and-pr", runId: 600, conclusion: "failure" }),
  job({ job: "push-and-pr", runId: 601 }),
  job({ job: "twins", runId: 700, conclusion: "failure" }),
  job({ job: "twins", runId: 700 }),
  job({ job: "twins", runId: 700, attempt: 2 }),
  job({ job: "own-label", labels: ["linux-box"], runner: "linux-box-7", minutes: 5 }),
  job({ job: "runnerbox", labels: ["self-hosted", "example-linux"], runner: "example-linux-1-1766534400", minutes: 4 }),
];

test("the app's summary says what `runnerbox report` says of the same log", () => {
  const rows = summarizeJobs(log);
  const summary = ciSummary(log);
  assert.equal(summary.jobs, rows.reduce((total, row) => total + row.ran, 0));
  assert.equal(summary.failed, rows.reduce((total, row) => total + row.failed, 0));
  assert.equal(summary.totalMs, rows.reduce((total, row) => total + row.totalMs, 0));
  assert.deepEqual(
    summary.passedOnRetry,
    rows.filter((row) => row.passedOnRetry > 0).map(({ workflow, job: name, runnerType, passedOnRetry, ran }) => ({ workflow, job: name, runnerType, passedOnRetry, ran })),
  );
  // Only the real retry: not the push beside the pull request, nor the matrix twins.
  assert.deepEqual(summary.passedOnRetry.map((row) => row.job), ["retry"]);
});

test("GitHub's runners are the ones GitHub named, a label of its own isn't, and runnerbox's are its own", () => {
  const summary = ciSummary(log);
  const minutes = (ms: number) => ms / MINUTE;
  // Nine Ubuntu jobs ran a minute each (the cancelled lint included), macOS 2, Windows 3.
  assert.equal(minutes(summary.githubMs), 14);
  assert.equal(minutes(summary.runnerboxMs), 4);
  assert.equal(minutes(summary.totalMs - summary.githubMs - summary.runnerboxMs), 5, "the label of its own is another runner");
  assert.equal(summary.ownMachine, true);
  assert.equal(ciSummary(log.filter((record) => record.job !== "runnerbox")).ownMachine, false);
  // Linux at $0.006 and macOS at $0.062 a minute; Windows isn't in the table.
  assert.equal(summary.githubPricedUsd, Math.round((9 * 0.006 + 2 * 0.062) * 100) / 100);
  assert.equal(minutes(summary.githubUnpricedMs), 3);
  assert.equal(ciSummary(log.filter((record) => record.job === "test (windows)")).githubPricedUsd, null, "nothing could be priced");
});

test("workflows named after each pull request count as one, as in `runnerbox report`", () => {
  const prs = [job({ workflow: "PR #100", runId: 900, conclusion: "failure" }), job({ workflow: "PR #100", runId: 900, attempt: 2 }), job({ workflow: "PR #101", runId: 901 })];
  assert.deepEqual(ciSummary(prs).passedOnRetry, [{ workflow: "PR #N", job: "test", runnerType: "ubuntu-latest", passedOnRetry: 1, ran: 3 }]);
});
