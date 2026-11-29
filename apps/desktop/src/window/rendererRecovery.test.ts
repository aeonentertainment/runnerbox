import assert from "node:assert/strict";
import { test } from "node:test";
import { isRecoverable, reloadSchedule } from "./rendererRecovery.ts";

test("a crash loop reloads quickly a few times, then waits for the oldest reload to age out", () => {
  const next = reloadSchedule({ delayMs: 500, maxAttempts: 3, windowMs: 60_000 });
  assert.deepEqual([next(0), next(1_000), next(2_000)], [500, 500, 500]);
  // The fourth crash waits until the first reload (at 500) is a minute old.
  assert.equal(next(3_000), 57_500);
  // Once the earlier reloads have aged out, it is quick again.
  assert.equal(next(200_000), 500);
});

test("only a crash, an out-of-memory or a kill is reloaded", () => {
  assert.ok(isRecoverable("oom"));
  assert.ok(!isRecoverable("clean-exit"));
  assert.ok(!isRecoverable("launch-failed"));
});
