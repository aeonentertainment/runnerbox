import type { AccountProblem } from "../threads/provider/ProviderAdapter.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { type AccountPause, pausedAfter, pausedSaid } from "./accountPause.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BILLING = { kind: "billing", resetsAt: null } as const;
const NOW = Date.UTC(2030, 0, 2, 12, 0);

test("tries on an account that can't be used come a minute apart at first, then at most 15, and at once on another account", () => {
  let pause: AccountPause | null = null;
  const waits: number[] = [];
  for (let tries = 0; tries < 6; tries += 1) {
    pause = pausedAfter(pause, BILLING, "first", NOW, 0);
    waits.push(pause.next / MINUTE);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 15, 15]);
  assert.equal(pausedAfter(pause, BILLING, "second", NOW, 0).next, MINUTE);
});

test("a usage limit waits for its reset or an hour, whichever is sooner, and a reset that isn't believable is dropped", () => {
  const limit = (resetsAt: number) => pausedAfter(null, { kind: "limit", resetsAt }, "first", NOW, 1_000);
  assert.equal(limit(NOW + 20 * MINUTE).next, 1_000 + 20 * MINUTE);
  assert.equal(limit(NOW + 5 * HOUR).next, 1_000 + HOUR);
  for (const resetsAt of [NOW - MINUTE, NOW + 30 * 24 * HOUR, 1e16]) {
    const pause = limit(resetsAt);
    assert.deepEqual([pause.problem.resetsAt, pause.next], [null, 1_000 + MINUTE]);
    assert.doesNotThrow(() => pausedSaid(pause.problem));
  }
});

test("the owner is told why reviews are paused and what to do, by cause", () => {
  const said = (kind: AccountProblem["kind"], resetsAt: number | null = null) => pausedSaid({ kind, resetsAt });
  for (const kind of ["refused", "billing", "sign_in", "verify", "key_refused", "no_credit", "limit"] as const) assert.match(said(kind), /^Reviews are paused: .+\. Or pick another account under Settings, Reviews\.$/);
  assert.match(said("refused"), /Claude refused the server's account\. Usually its plan has ended or a payment is past due\. Check the plan at claude\.ai, or ask the organization's owner\./);
  assert.match(said("sign_in"), /Sign in again on the server\./);
  assert.match(said("key_refused"), /API key was refused\. Replace it in Settings, Providers\./);
  assert.match(said("limit", Date.UTC(2030, 0, 2, 15, 30)), /reached a usage limit\. Reviews resume after it resets, at 2030-01-02 15:30 UTC\./);
});
