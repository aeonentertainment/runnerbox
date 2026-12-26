import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewLimits } from "@runnerbox/contracts";
import { makeLimitsQueue } from "./limitsQueue.ts";

const limits: ReviewLimits = { autoPerDay: 40, maxChangedLines: 3000, noDailyLimit: false };
// Long enough for every step of the queue a released answer starts.
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

// A server whose answers are released by hand, one save at a time, in the order they came.
function slowServer() {
  const sent: Array<ReviewLimits> = [];
  const answers: Array<{ readonly ok: () => void; readonly refuse: () => void }> = [];
  const shown: Array<ReviewLimits | null> = [];
  const change = makeLimitsQueue(
    (next) =>
      new Promise<void>((resolve, reject) => {
        sent.push(next);
        answers.push({ ok: resolve, refuse: () => reject(new Error("refused")) });
      }),
    (asked) => shown.push(asked),
  );
  // Waits for the save on its way first: the queue sends it a moment after the change.
  const answer = async (how: "ok" | "refuse" = "ok") => {
    await settle();
    answers.shift()?.[how]();
    await settle();
  };
  return { sent, shown, change, answer };
}

test("a number typed, then the limit turned off and on before any answer, keeps the number, and each save waits for the one before", async () => {
  const server = slowServer();
  void server.change(limits, { autoPerDay: 17 });
  void server.change(limits, { noDailyLimit: true });
  void server.change(limits, { noDailyLimit: false });
  await settle();
  assert.equal(server.sent.length, 1);
  await server.answer();
  await server.answer();
  await server.answer();
  assert.deepEqual(server.sent, [
    { ...limits, autoPerDay: 17 },
    { ...limits, autoPerDay: 17, noDailyLimit: true },
    { ...limits, autoPerDay: 17, noDailyLimit: false },
  ]);
  // The row shows what was last asked for until the newest save settles.
  assert.deepEqual(server.shown.at(-2), { ...limits, autoPerDay: 17, noDailyLimit: false });
  assert.equal(server.shown.at(-1), null);
});

test("a number typed, then the limit turned off, ends off with the number, whichever answer comes last", async () => {
  const server = slowServer();
  void server.change(limits, { autoPerDay: 17 });
  void server.change(limits, { noDailyLimit: true });
  await server.answer();
  await server.answer();
  assert.deepEqual(server.sent.at(-1), { ...limits, autoPerDay: 17, noDailyLimit: true });
});

test("the limit turned on, then a number typed before the answer, keeps the limit on", async () => {
  const server = slowServer();
  const off = { ...limits, noDailyLimit: true };
  void server.change(off, { noDailyLimit: false });
  void server.change(off, { autoPerDay: 25 });
  await server.answer();
  await server.answer();
  assert.deepEqual(server.sent, [
    { ...limits, noDailyLimit: false },
    { ...limits, autoPerDay: 25, noDailyLimit: false },
  ]);
});

test("a double click on the switch ends where the second click left it", async () => {
  const server = slowServer();
  void server.change(limits, { noDailyLimit: true });
  void server.change(limits, { noDailyLimit: false });
  await server.answer();
  await server.answer();
  assert.deepEqual(
    server.sent.map((each) => each.noDailyLimit),
    [true, false],
  );
});

test("a save refused in the middle doesn't stop the ones after it, and the row shows what was asked until the newest settles", async () => {
  const server = slowServer();
  void server.change(limits, { autoPerDay: 17 });
  void server.change(limits, { noDailyLimit: true });
  await server.answer("refuse");
  assert.notEqual(server.shown.at(-1), null);
  await server.answer();
  assert.deepEqual(server.sent.at(-1), { ...limits, autoPerDay: 17, noDailyLimit: true });
  assert.equal(server.shown.at(-1), null);
});
