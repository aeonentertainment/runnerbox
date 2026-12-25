import assert from "node:assert/strict";
import { test } from "node:test";
import { type LocalNetworkWaitState, localNetworkWait } from "./localNetworkWait.ts";

// A stand-in for main: counts the panes opened and the probes started and stopped, and ends the
// running probe on `answer`.
function standIn(graceMs = 1_000) {
  const seen = { opened: 0, probes: [] as Array<{ host: string; port: number | null; stopped: boolean }>, retries: 0, states: [] as LocalNetworkWaitState[] };
  let ending: ((reached: boolean) => void) | null = null;
  const wait = localNetworkWait({
    bridge: {
      openSettings: async () => void seen.opened++,
      waitForHost: (host, port, onEnd) => {
        const probe = { host, port, stopped: false };
        seen.probes.push(probe);
        ending = onEnd;
        return () => void (probe.stopped = true);
      },
    },
    host: "user@example.local",
    port: null,
    retry: () => void seen.retries++,
    onChange: (state) => seen.states.push(state),
    graceMs,
  });
  return { wait, seen, answer: (reached: boolean) => ending?.(reached) };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the button opens the pane and starts one probe for ssh's host; pressing again only reopens the pane", () => {
  const { wait, seen } = standIn();
  wait.press();
  wait.press();
  assert.equal(seen.opened, 2);
  assert.deepEqual(seen.probes, [{ host: "user@example.local", port: null, stopped: false }]);
  assert.deepEqual(wait.state(), { kind: "waiting", reopen: false });
});

test("an answer retries exactly once, and nothing after it starts or retries anything", () => {
  const { wait, seen, answer } = standIn();
  wait.press();
  answer(true);
  answer(true);
  wait.press();
  wait.cameBack();
  assert.equal(seen.retries, 1);
  assert.equal(seen.probes.length, 1);
  assert.deepEqual(wait.state(), { kind: "blocked" });
});

test("a probe that gives up leaves the button, and no retry", () => {
  const { wait, seen, answer } = standIn();
  wait.press();
  answer(false);
  assert.equal(seen.retries, 0);
  assert.deepEqual(wait.state(), { kind: "blocked" });
});

test("cancelling and the failure going each stop the probe, and a late answer then retries nothing", () => {
  const cancelled = standIn();
  cancelled.wait.press();
  cancelled.wait.cancel();
  cancelled.answer(true);
  assert.equal(cancelled.seen.probes[0]?.stopped, true);
  assert.equal(cancelled.seen.retries, 0);
  assert.deepEqual(cancelled.wait.state(), { kind: "blocked" });

  const gone = standIn();
  gone.wait.press();
  gone.wait.end();
  gone.answer(true);
  gone.wait.press();
  assert.equal(gone.seen.probes[0]?.stopped, true);
  assert.equal(gone.seen.probes.length, 1);
  assert.equal(gone.seen.retries, 0);
});

test("coming back offers a relaunch only if the machine still hasn't answered a while later", async () => {
  const still = standIn(20);
  still.wait.press();
  still.wait.cameBack();
  assert.deepEqual(still.wait.state(), { kind: "waiting", reopen: false });
  await pause(40);
  assert.deepEqual(still.wait.state(), { kind: "waiting", reopen: true });

  const answered = standIn(20);
  answered.wait.press();
  answered.wait.cameBack();
  answered.answer(true);
  await pause(40);
  assert.deepEqual(answered.wait.state(), { kind: "blocked" });
  assert.equal(answered.seen.retries, 1);

  const notPressed = standIn(20);
  notPressed.wait.cameBack();
  await pause(40);
  assert.deepEqual(notPressed.wait.state(), { kind: "blocked" });
});
