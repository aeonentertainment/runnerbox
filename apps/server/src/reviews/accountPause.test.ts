import assert from "node:assert/strict";
import { test } from "node:test";
import { type AccountPause, pausedAfter, pausedSaid } from "./accountPause.ts";

const MINUTE = 60_000;
const PLAN = { kind: "plan", resetsAt: null } as const;

test("tries on an account that can't be used come a minute apart at first, then at most 15, and at once on another account", () => {
  let pause: AccountPause | null = null;
  const waits: number[] = [];
  for (let tries = 0; tries < 6; tries += 1) {
    pause = pausedAfter(pause, PLAN, "first", 0);
    waits.push(pause.next / MINUTE);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 15, 15]);
  assert.equal(pausedAfter(pause, PLAN, "second", 0).next, MINUTE);
});

test("a usage limit that says when it resets waits for that, and one already past waits as any other", () => {
  assert.equal(pausedAfter(null, { kind: "limit", resetsAt: 90 * MINUTE }, "first", 0).next, 90 * MINUTE);
  assert.equal(pausedAfter(null, { kind: "limit", resetsAt: 10 }, "first", 20).next, 20 + MINUTE);
});

test("the owner is told why reviews are paused and what to do, with when a limit resets", () => {
  assert.match(pausedSaid(PLAN), /^Reviews are paused: .*plan has ended or a payment is past due\. Renew it, or pick another account under Settings, Providers\./);
  assert.match(pausedSaid({ kind: "sign_in", resetsAt: null }), /signed out .* Sign in again on the server/);
  assert.match(pausedSaid({ kind: "limit", resetsAt: Date.UTC(2030, 0, 2, 15, 30) }), /usage limit\. They start again on their own once it resets at 2030-01-02 15:30 UTC/);
});
