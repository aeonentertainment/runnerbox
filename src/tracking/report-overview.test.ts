import assert from "node:assert/strict";
import { test } from "node:test";
import { formatOverview } from "./format-overview.ts";
import { displayWidth } from "./display-width.ts";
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
  waits: 10,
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
    [row("build", { totalMs: 90 * MIN }), row("test", { failed: 3, passedOnRetry: 2 }), row("deploy", { ran: 12, waits: 12, queueP50Ms: 95_000, queueP90Ms: 300_000, totalMs: 10 * MIN })],
    { window, all: false },
  );
  assert.deepEqual(sentences, [
    [{ name: "build" }, " used the most runner time: 1h 30m, 75% of 2h 00m in the last 7 days."],
    [{ name: "test" }, " looks flaky: 2 of the 10 times it ran, it failed and a later retry of the same commit passed."],
    [{ name: "deploy" }, " waits longest for a runner: typically 1m 35s over its 12 runs, and sometimes 5m 00s."],
  ]);
});

test("failures no retry passed aren't called flaky, and short waits, or long ones over few runs, aren't mentioned", () => {
  const { sentences } = overviewOf([row("build", { failed: 4 }), row("test", { queueP50Ms: 20_000 }), row("deploy", { ran: 3, waits: 3, queueP50Ms: 40_000, queueP90Ms: 300_000 }), row("lint", { ran: 11, waits: 9, queueP50Ms: 40_000, queueP90Ms: 300_000 })], { window, all: false });
  assert.equal(sentences.length, 1);
});

test("slow waits get a word only when they're far longer than typical", () => {
  const { sentences } = overviewOf([row("deploy", { queueP50Ms: 60_000, queueP90Ms: 120_000 })], { window, all: false });
  assert.deepEqual(sentences.at(-1), [{ name: "deploy" }, " waits longest for a runner: typically 1m 00s over its 10 runs."]);
});

test("short totals keep their seconds", () => {
  const { sentences } = overviewOf([row("build", { totalMs: 31_000 }), row("test", { totalMs: 29_000 })], { window, all: false });
  assert.deepEqual(sentences[0], [{ name: "build" }, " used the most runner time: 31s, 52% of 1m 00s in the last 7 days."]);
});

test("wide characters count as two columns, and names that differ only in the middle stay apart", () => {
  const wide = text([row(`テスト${"長".repeat(60)}`), row("build", { runnerType: "macos-14" })]);
  for (const line of wide.split("\n")) assert.ok(displayWidth(line) <= 100, `${displayWidth(line)}: ${line}`);

  const middle = (shard: string) => `integration ${"x".repeat(50)} ${shard} ${"y".repeat(50)}`;
  const lines = text([row(middle("alpha")), row(middle("omega"))]).split("\n").filter((line) => line.endsWith(" 50%"));
  assert.equal(lines.length, 2);
  assert.notEqual(lines[0]!.split("  ")[0], lines[1]!.split("  ")[0]);
  assert.match(lines[0]!, /alpha/);
});

test("a long runner label beside the no-runner column still fits 100 columns", () => {
  const wide = text([row(`integration ${"x".repeat(60)}`, { noRunner: 1 }), row("build", { runnerType: `self-hosted-${"y".repeat(60)}`, waits: 10_000, ran: 10_000, failed: 1_000, passedOnRetry: 1_000, noRunner: 1_000 })]);
  for (const line of wide.split("\n")) assert.ok(displayWidth(line) <= 100, `${displayWidth(line)}: ${line}`);
});

test("jobs that never got a runner get a column only when some didn't", () => {
  assert.match(text([row("build", { noRunner: 2 }), row("test")]), /^build +10 +0 +0 +2 /m);
  assert.doesNotMatch(text([row("build"), row("test")]), / no\n/);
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
