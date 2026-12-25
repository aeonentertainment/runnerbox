import assert from "node:assert/strict";
import { test } from "node:test";
import { localNetworkWait } from "./localNetworkWait.ts";

// A stand-in for main: counts the panes opened and the waits started and stopped, and ends the
// running wait on `answer`.
function standIn({ canWait = true, opens = true, graceMs = 1_000 } = {}) {
  const seen = { opened: 0, waits: [] as Array<{ stopped: boolean }>, retries: 0 };
  let ending: ((reached: boolean) => void) | null = null;
  const wait = localNetworkWait({
    bridge: {
      openSettings: async () => {
        seen.opened++;
        if (!opens) throw new Error("no handler");
      },
      canWait: async () => canWait,
      waitForMachine: (onEnd) => {
        const one = { stopped: false };
        seen.waits.push(one);
        ending = onEnd;
        return () => void (one.stopped = true);
      },
    },
    retry: () => void seen.retries++,
    onChange: () => undefined,
    graceMs,
  });
  return { wait, seen, answer: (reached: boolean) => ending?.(reached) };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => pause(0);

test("the button opens the pane, then starts one wait; pressing again only reopens the pane", async () => {
  const { wait, seen } = standIn();
  await settle();
  wait.press();
  await settle();
  wait.press();
  await settle();
  assert.equal(seen.opened, 2);
  assert.equal(seen.waits.length, 1);
  assert.deepEqual(wait.state(), { waits: true, phase: "waiting" });
});

test("through a jump host the pane opens and nothing waits", async () => {
  const { wait, seen } = standIn({ canWait: false });
  await settle();
  wait.press();
  await settle();
  assert.equal(seen.opened, 1);
  assert.equal(seen.waits.length, 0);
  assert.deepEqual(wait.state(), { waits: false, phase: "blocked" });
});

test("when System Settings won't open, the screen says so and doesn't wait", async () => {
  const { wait, seen } = standIn({ opens: false });
  await settle();
  wait.press();
  await settle();
  assert.equal(seen.waits.length, 0);
  assert.equal(wait.state().phase, "unopened");
});

test("an answer retries exactly once, and nothing after it starts or retries anything", async () => {
  const { wait, seen, answer } = standIn();
  await settle();
  wait.press();
  await settle();
  answer(true);
  answer(true);
  wait.press();
  wait.cameBack();
  await settle();
  assert.equal(seen.retries, 1);
  assert.equal(seen.waits.length, 1);
});

test("a wait that gives up leaves the button, and no retry", async () => {
  const { wait, seen, answer } = standIn();
  await settle();
  wait.press();
  await settle();
  answer(false);
  assert.equal(seen.retries, 0);
  assert.equal(wait.state().phase, "blocked");
});

test("cancelling and the failure going each stop the wait, and a late answer then retries nothing", async () => {
  const cancelled = standIn();
  await settle();
  cancelled.wait.press();
  await settle();
  cancelled.wait.cancel();
  cancelled.answer(true);
  assert.equal(cancelled.seen.waits[0]?.stopped, true);
  assert.equal(cancelled.seen.retries, 0);
  assert.equal(cancelled.wait.state().phase, "blocked");

  const gone = standIn();
  await settle();
  gone.wait.press();
  await settle();
  gone.wait.end();
  gone.answer(true);
  gone.wait.press();
  await settle();
  assert.equal(gone.seen.waits[0]?.stopped, true);
  assert.equal(gone.seen.waits.length, 1);
  assert.equal(gone.seen.retries, 0);
});

test("coming back offers a relaunch only if the machine still hasn't answered a while later", async () => {
  const still = standIn({ graceMs: 20 });
  await settle();
  still.wait.press();
  await settle();
  still.wait.cameBack();
  assert.equal(still.wait.state().phase, "waiting");
  await pause(40);
  assert.equal(still.wait.state().phase, "reopen");

  const answered = standIn({ graceMs: 20 });
  await settle();
  answered.wait.press();
  await settle();
  answered.wait.cameBack();
  answered.answer(true);
  await pause(40);
  assert.equal(answered.wait.state().phase, "blocked");
  assert.equal(answered.seen.retries, 1);

  const notPressed = standIn({ graceMs: 20 });
  notPressed.wait.cameBack();
  await pause(40);
  assert.equal(notPressed.wait.state().phase, "blocked");
});
