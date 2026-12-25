import assert from "node:assert/strict";
import { test } from "node:test";
import type { CiSummary } from "@runnerbox/contracts";
import { speedLayout } from "./speedLayout.ts";

const summary = (fields: Partial<CiSummary> = {}): CiSummary => ({ jobs: 1, failed: 0, totalMs: 60_000, githubMs: 60_000, runnerboxMs: 0, githubPricedUsd: 0.01, githubUnpricedMs: 0, typicalJobMs: 60_000, typicalWaitMs: 1_000, passedOnRetry: [], ownMachine: false, upRunning: false, readBackTo: null, isPrivate: null, ...fields });

test("an offline machine and one on an older server are never waited for, and don't decide the layout", () => {
  const answers = [
    { environmentId: "this", canAnswer: true, data: summary(), isError: false },
    { environmentId: "offline", canAnswer: false, data: undefined, isError: false },
    { environmentId: "older", canAnswer: false, data: undefined, isError: false },
  ];
  assert.deepEqual(speedLayout(answers, "this", false), { decided: true, own: false });
});

test("a machine that can answer is waited for until it does, or the wait is over", () => {
  const answers = [
    { environmentId: "this", canAnswer: true, data: summary(), isError: false },
    { environmentId: "slow", canAnswer: true, data: undefined, isError: false },
  ];
  assert.equal(speedLayout(answers, "this", false).decided, false);
  assert.equal(speedLayout(answers, "this", true).decided, true);
  assert.equal(speedLayout([...answers.slice(0, 1), { environmentId: "slow", canAnswer: true, data: summary({ upRunning: true }), isError: false }], "this", false).own, true, "up running on another machine");
});

test("a machine that disconnected keeps the layout its last summary gave", () => {
  const answers = [{ environmentId: "this", canAnswer: false, data: summary({ ownMachine: true }), isError: false }];
  assert.deepEqual(speedLayout(answers, "this", false), { decided: true, own: true });
});

test("with no summary on the active machine, the machine layout", () => {
  assert.equal(speedLayout([{ environmentId: "older", canAnswer: false, data: undefined, isError: false }], "older", false).own, true);
});
