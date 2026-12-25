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

// Queued kinds' jobs start queueing at `queuedFrom`. A `stuck` kind has jobs queued but its slots never
// ask, as when its image never builds.
type Scenario = { slots: number; kinds: ReadonlyArray<{ name: string; queued: boolean; slots?: number; stuck?: boolean }>; failFirstRemoval?: boolean; queuedFrom?: number };

// Runs every kind's slot for ten simulated minutes and counts each kind's registrations. A runner of
// a queued kind takes a minute's job; any other waits until it's removed.
async function tenMinutes({ slots, kinds, failFirstRemoval = false, queuedFrom = 0 }: Scenario) {
  const sim = simulation();
  const pool = createPool({
    slots: () => slots,
    warm: 1,
    kinds: kinds.map(({ name, slots = 1 }) => ({ name, label: `example-${name}`, slots })),
    now: () => sim.clock.now,
    demand: async () => new Map(kinds.filter((kind) => kind.queued && sim.clock.now >= queuedFrom).map(({ name }) => [name, 1])),
  });
  const registrations = new Map<string, number>(kinds.map(({ name }) => [name, 0]));
  const removed = new Map<number, () => void>();
  let nextId = 0;
  let failing = failFirstRemoval;
  for (const { name, queued, slots: kindSlots = 1, stuck } of kinds) {
    if (stuck) continue;
    void runSlots(`box-${name}`, kindSlots, {
      mint: async () => (registrations.set(name, (registrations.get(name) ?? 0) + 1), { runnerId: ++nextId, jitConfig: String(nextId) }),
      // The registration stands in for a real one, and only carries the runner's id.
      runContainer: async (slot, registration) => {
        const runnerId = Number(registration);
        if (queued && sim.clock.now >= queuedFrom) {
          pool.started(name, slot);
          await sim.wait(60_000);
        } else await new Promise<void>((resolve) => removed.set(runnerId, resolve));
        return { exitCode: 0, lastLine: null };
      },
      image: () => "app:1",
      roomForJob: async () => null,
      joinLine: () => ({ room: async () => null, leave: () => {} }),
      // GitHub refuses the first removal, as it would a runner that just took a job.
      release: async (runnerId) => {
        if (failing && removed.has(runnerId)) {
          failing = false;
          return "busy" as const;
        }
        removed.get(runnerId)?.();
        return queued ? ("gone" as const) : ("removed" as const);
      },
      pool: { admit: (slot) => pool.admit(name, slot), leave: (slot) => pool.leave(name, slot), surplus: (slot) => pool.surplus(name, slot), kept: (slot) => pool.kept(name, slot) },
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
  return registrations;
}

test("with one slot, a kind whose jobs keep queueing gets it, though two other kinds want warm runners", async () => {
  const registered = await tenMinutes({ slots: 1, kinds: [{ name: "warm-a", queued: false }, { name: "warm-b", queued: false }, { name: "busy", queued: true }] });
  assert.ok((registered.get("busy") ?? 0) >= 9, `the queued kind registered ${registered.get("busy")} runners`);
  assert.equal((registered.get("warm-a") ?? 0) + (registered.get("warm-b") ?? 0), 0);
});

test("two kinds whose jobs keep queueing share one slot, though each has a slot that asks first", async () => {
  const registered = await tenMinutes({ slots: 1, kinds: [{ name: "first", queued: true, slots: 2 }, { name: "second", queued: true, slots: 2 }] });
  assert.ok(Math.min(registered.get("first") ?? 0, registered.get("second") ?? 0) >= 4, JSON.stringify([...registered]));
});

test("when a warm runner the pool let go can't be removed, the other warm runner gives way instead", async () => {
  const registered = await tenMinutes({ slots: 2, failFirstRemoval: true, queuedFrom: 60_000, kinds: [{ name: "warm-a", queued: false }, { name: "warm-b", queued: false }, { name: "busy", queued: true }] });
  assert.ok((registered.get("busy") ?? 0) >= 5, `the queued kind registered ${registered.get("busy")} runners`);
});

test("a kind whose slots never ask, as with an image that won't build, holds no place back", async () => {
  const registered = await tenMinutes({ slots: 1, kinds: [{ name: "runs", queued: true }, { name: "broken", queued: true, stuck: true }] });
  assert.ok((registered.get("runs") ?? 0) >= 9, `the working kind registered ${registered.get("runs")} runners`);
});
