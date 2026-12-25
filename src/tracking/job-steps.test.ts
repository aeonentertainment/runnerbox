import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobRecord } from "./job-record.ts";
import { jobStepsOf } from "./job-steps.ts";

let id = 0;
// A passing run of "test" on `labels`, its steps given as [name, seconds].
function run(labels: string[], steps: [string, number][], conclusion = "success"): JobRecord {
  id++;
  const start = Date.UTC(2026, 0, 1, 0, id);
  const seconds = steps.reduce((sum, [, step]) => sum + step, 0);
  return {
    v: 1,
    repo: "owner/name",
    workflow: "ci",
    job: "test",
    jobId: id,
    runId: id,
    attempt: 1,
    branch: "main",
    conclusion,
    runner: "runner-1",
    labels,
    createdAt: new Date(start).toISOString(),
    startedAt: new Date(start).toISOString(),
    completedAt: new Date(start + seconds * 1000).toISOString(),
    steps: steps.map(([name, step]) => ({ name, conclusion: "success", ms: step * 1000 })),
  };
}

const options = { by: "labels" as const, window: "the last 7 days" };
const checkout = "Run actions/checkout@0123456789abcdef0123456789abcdef01234567";

test("one runner type: how long the job takes, which step takes the most, and quick steps folded away", () => {
  const records = Array.from({ length: 4 }, () => run(["ubuntu-latest"], [["Set up job", 0], [checkout, 2], ["Run tests", 30], ["Complete job", 0]]));
  const { sentences, header, rows, footer } = jobStepsOf(records, "test", options);
  assert.deepEqual(sentences, [
    [{ name: "test" }, " passed 4 times on ubuntu-latest in the last 7 days: typically 32s."],
    [{ name: "Run tests" }, " takes the most of it: typically 30s, 94% of the job's step time."],
  ]);
  assert.deepEqual(header, ["step", "typical", "slow", "share"]);
  assert.deepEqual(rows, [["Run actions/checkout", "2s", "2s", "6%"], ["Run tests", "30s", "30s", "94%"]]);
  assert.equal(footer, "and 2 steps under 1s");
});

test("across runner types: fastest first, and the step that makes up most of the slower one's extra time", () => {
  const records = [
    run(["macos-14"], [["Install", 40], ["Run tests", 90]]),
    run(["ubuntu-latest"], [["Install", 20], ["Run tests", 30]]),
    run(["ubuntu-latest"], [["Install", 20], ["Run tests", 30]]),
  ];
  const { sentences, header } = jobStepsOf(records, "test", options);
  assert.deepEqual(header, ["step", "ubuntu-latest", "macos-14"]);
  assert.deepEqual(sentences[1], ["On macos-14 it typically takes 1m 20s longer than on ubuntu-latest, most of it in ", { name: "Run tests" }, ": 1m 00s longer."]);
});

test("a job that never passed says so, with no table", () => {
  const { sentences, rows } = jobStepsOf([run(["ubuntu-latest"], [["Run tests", 30]], "failure")], "test", options);
  assert.equal(sentences.length, 1);
  assert.equal(rows.length, 0);
});
