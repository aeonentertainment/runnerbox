import assert from "node:assert/strict";
import { test } from "node:test";
import { formatOverview } from "./format-report.ts";
import { formatOverviewMarkdown } from "./format-report-markdown.ts";
import type { JobSummary } from "./report.ts";
import { overviewOf } from "./report-overview.ts";

const MIN = 60_000;

const row = (job: string, fields: Partial<JobSummary> = {}): JobSummary => ({
  workflow: "ci",
  job,
  runnerType: "ubuntu-latest",
  ran: 10,
  failed: 0,
  passedOnRetry: 0,
  noRunner: 0,
  p50Ms: 2 * MIN,
  p90Ms: 3 * MIN,
  queueP50Ms: 5_000,
  queueP90Ms: 10_000,
  waitShare: 0.05,
  totalMs: 20 * MIN,
  vmLowP50MiB: null,
  hostLowP50MiB: null,
  vmSwapP90MiB: null,
  ...fields,
});

const window = "the last 7 days";
const text = (rows: JobSummary[], all = false) => formatOverview(overviewOf(rows, { window, all }), { color: false });

test("the verdict names the job and the number for runner time, a retry that passed, and the longest wait", () => {
  const { sentences } = overviewOf(
    [row("build", { totalMs: 90 * MIN }), row("test", { failed: 3, passedOnRetry: 2 }), row("deploy", { ran: 5, queueP50Ms: 95_000, queueP90Ms: 300_000, totalMs: 10 * MIN })],
    { window, all: false },
  );
  assert.deepEqual(sentences, [
    [{ name: "build" }, " used the most runner time: 1h 30m, 75% of 2h 00m in the last 7 days."],
    [{ name: "test" }, " looks flaky: it failed, then passed on a retry of the same commit, twice out of 10 times it ran."],
    [{ name: "deploy" }, " waits longest for a runner: typically 1m 35s, and 1 in 10 waits 5m 00s or more."],
  ]);
});

test("failures no retry passed aren't called flaky, and short waits aren't mentioned", () => {
  const { sentences } = overviewOf([row("build", { failed: 4 }), row("test", { queueP50Ms: 20_000 })], { window, all: false });
  assert.equal(sentences.length, 1);
});

test("the table fits 100 columns, keeps both ends of a long name, and has a runner column only for more than one", () => {
  const long = `integration (${"x".repeat(80)}, shard 3 of 4)`;
  const mixed = text([row(long), row("build", { runnerType: "macos-14" })]);
  for (const line of mixed.split("\n")) assert.ok(line.length <= 100, `${line.length}: ${line}`);
  assert.match(mixed, /integration \(x+…x*, shard 3 of 4\)/);
  assert.match(mixed, /^job +runner/m);
  assert.doesNotMatch(text([row(long), row("build")]), /runner {2}/);
});

test("past ten jobs the table says how many more --all shows", () => {
  const rows = Array.from({ length: 12 }, (_, index) => row(`job ${index}`, { totalMs: (20 - index) * MIN }));
  assert.match(text(rows), /\nand 2 more, --all$/);
  assert.match(text(rows, true), /\njob 11 .*$/);
});

test("in Markdown, names are code that a backtick or a pipe can't break out of", () => {
  const markdown = formatOverviewMarkdown(overviewOf([row("a`b|c")], { window, all: false }), { repo: "owner/name", window });
  assert.match(markdown, /^`a'b\|c` used all 20m/m);
  assert.match(markdown, /^\| a`b\\\|c \|/m);
});
