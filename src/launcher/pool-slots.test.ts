import assert from "node:assert/strict";
import { test } from "node:test";
import { createPool } from "./pool.ts";
import { runSlots } from "./run-slots.ts";

// The real pool and slots on a simulated clock. Timers fire in time order once every promise they
// started has settled, so minutes pass in milliseconds.
function simulation() {
  const clock = { now: 0 };
  const timers: { at: number; fire: () => void }[] = [];
  const at = (ms: number, fire: () => void) => void timers.push({ at: clock.now + ms, fire });
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    clock,
    wait: (ms: number) => new Promise<void>((resolve) => at(ms, resolve)),
    every: (ms: number, check: () => Promise<void>) => {
      let on = true;
      const tick = () => on && void check().finally(() => at(ms, tick));
      at(ms, tick);
      return () => void (on = false);
    },
    runFor: async (ms: number) => {
      const end = clock.now + ms;
      for (;;) {
        await settle();
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        clock.now = next.at;
        next.fire();
      }
      clock.now = end;
    },
  };
}

test("with one slot, a kind whose jobs keep queueing gets it, though two other kinds want warm runners", async () => {
  const sim = simulation();
  const kinds = ["warm-a", "warm-b", "busy"].map((name) => ({ name, label: `example-${name}`, slots: 1 }));
  const pool = createPool({ slots: () => 1, warm: 1, kinds, now: () => sim.clock.now, demand: async () => new Map([["busy", 1]]) });
  const registrations = new Map<string, number>();
  // A runner of a warm kind waits until it's removed; one of the busy kind takes a minute's job.
  const removed = new Map<number, () => void>();
  let nextId = 0;
  for (const { name } of kinds) {
    void runSlots(`box-${name}`, 1, {
      mint: async () => (registrations.set(name, (registrations.get(name) ?? 0) + 1), { runnerId: ++nextId, jitConfig: "not-a-real-jit-config" }),
      runContainer: async (slot) => {
        const runnerId = nextId;
        if (name === "busy") {
          pool.started(name, slot);
          await sim.wait(60_000);
          return { exitCode: 0, lastLine: null };
        }
        await new Promise<void>((resolve) => removed.set(runnerId, resolve));
        return { exitCode: 0, lastLine: null };
      },
      image: () => "app:1",
      roomForJob: async () => null,
      joinLine: () => ({ room: async () => null, leave: () => {} }),
      release: async (runnerId) => {
        removed.get(runnerId)?.();
        return name !== "busy";
      },
      pool: { admit: (slot) => pool.admit(name, slot), leave: (slot) => pool.leave(name, slot), surplus: (slot) => pool.surplus(name, slot) },
      every: sim.every,
      wait: sim.wait,
      now: () => 1_700_000_000_000 + sim.clock.now,
      monotonic: () => sim.clock.now,
      log: () => {},
      record: () => {},
      stopping: () => false,
    });
  }
  await sim.runFor(10 * 60_000);
  assert.ok((registrations.get("busy") ?? 0) >= 9, `the queued kind registered ${registrations.get("busy") ?? 0} runners`);
  assert.equal((registrations.get("warm-a") ?? 0) + (registrations.get("warm-b") ?? 0), 0);
});
