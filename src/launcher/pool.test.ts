import assert from "node:assert/strict";
import { test } from "node:test";
import { createPool } from "./pool.ts";

const kinds = [
  { name: "linux", label: "example-linux", slots: 4 },
  { name: "light", label: "example-light", slots: 3 },
];

// A pool whose demand is whatever `waiting` holds when it's read, or a failed read while `failing`,
// and a clock tests move on.
function pool({ slots = 5, warm = 1, waiting = new Map<string, number>() as Map<string, number> | null } = {}) {
  const clock = { now: 0 };
  const state = { waiting, failing: false };
  const demand = async () => {
    if (state.failing) throw new Error("serve is restarting");
    return state.waiting;
  };
  const made = createPool({ slots: () => slots, warm, kinds, demand, now: () => clock.now });
  return { pool: made, state, later: (ms = 60_000) => void (clock.now += ms) };
}

test("each kind keeps its warm runners, plus one for each job waiting for its label", async () => {
  const { pool: p, state, later } = pool();
  assert.equal(await p.admit("linux", 1), null);
  assert.match((await p.admit("linux", 2)) ?? "", /no job is waiting for example-linux/);
  state.waiting = new Map([["linux", 2]]);
  later();
  assert.equal(await p.admit("linux", 2), null);
  assert.equal(await p.admit("linux", 3), null);
  assert.match((await p.admit("linux", 4)) ?? "", /no job is waiting/);
  // A runner that took a job no longer counts as waiting, so another can register.
  p.started("linux", 1);
  assert.equal(await p.admit("linux", 4), null);
  assert.match((await p.admit("linux", 5)) ?? "", /all 4 of linux's slots/);
});

test("together the kinds stay within the pool, and a full pool takes an idle runner back for a kind with jobs", async () => {
  const { pool: p, state, later } = pool({ slots: 3, waiting: new Map([["light", 2]]) });
  assert.equal(await p.admit("light", 1), null);
  assert.equal(await p.admit("light", 2), null);
  assert.equal(await p.admit("light", 3), null);
  // Light took the whole pool, so linux's warm runner waits, and asking marks the spare one.
  assert.match((await p.admit("linux", 1)) ?? "", /pool's 3 slots are in use/);
  assert.equal(p.surplus("light", 3), false, "light needs warm 1 plus 2 waiting, so none is spare");
  // One takes a job, but the queue still counts it until the next look, so nothing is spare yet.
  p.started("light", 1);
  assert.equal(p.surplus("light", 3), false);
  // The next look finds nothing waiting: light needs only its warm runner, so one idle runner is spare.
  state.waiting = new Map();
  later();
  assert.match((await p.admit("linux", 1)) ?? "", /pool's 3 slots/);
  assert.equal(p.surplus("light", 3), true);
  assert.equal(p.surplus("light", 2), false, "the other idle runner stays as light's warm one");
  assert.equal(p.surplus("light", 1), false, "a runner on a job is never taken back");
  p.leave("light", 3);
  assert.equal(await p.admit("linux", 1), null);
});

test("another kind's queued job takes a warm runner's place, but its warm runner doesn't", async () => {
  const { pool: p, state, later } = pool({ slots: 1 });
  assert.equal(await p.admit("linux", 1), null);
  later(30_000);
  assert.match((await p.admit("light", 1)) ?? "", /pool's 1 slots are in use/);
  assert.equal(p.surplus("linux", 1), false, "light only wants a warm runner, and linux has the one");
  state.waiting = new Map([["light", 1]]);
  later(2_000);
  assert.match((await p.admit("light", 1)) ?? "", /pool's 1 slots are in use/);
  assert.equal(p.surplus("linux", 1), true);
  p.leave("linux", 1);
  assert.equal(await p.admit("light", 1), null);
});

test("a job queued for a label reaches a spare slot once the 2 seconds its last read is kept are up", async () => {
  const { pool: p, state, later } = pool();
  assert.equal(await p.admit("linux", 1), null);
  state.waiting = new Map([["linux", 1]]);
  later(1_000);
  assert.match((await p.admit("linux", 2)) ?? "", /no job is waiting/, "the read a second ago still counts");
  later(1_000);
  assert.equal(await p.admit("linux", 2), null);
});

test("a runner admitted less than 30 seconds ago isn't given up to another kind, even when demand no longer counts its job", async () => {
  const { pool: p, state, later } = pool({ slots: 3, waiting: new Map([["light", 2]]) });
  for (const slot of [1, 2, 3]) assert.equal(await p.admit("light", slot), null);
  state.waiting = new Map();
  later(2_000);
  assert.match((await p.admit("linux", 1)) ?? "", /pool's 3 slots/);
  assert.equal(p.surplus("light", 3), false, "GitHub may not have handed it its job yet");
  later(28_000);
  assert.match((await p.admit("linux", 1)) ?? "", /pool's 3 slots/);
  assert.equal(p.surplus("light", 3), true);
});

test("a read that fails keeps the last good answer for 30 seconds, then every kind may fill its own slots", async () => {
  const { pool: p, state, later } = pool();
  assert.equal(await p.admit("linux", 1), null);
  state.failing = true;
  later(2_000);
  assert.match((await p.admit("linux", 2)) ?? "", /no job is waiting/, "one failed read admits nothing extra");
  state.failing = false;
  later(2_000);
  assert.match((await p.admit("linux", 2)) ?? "", /no job is waiting/);
  state.failing = true;
  later(28_000);
  assert.match((await p.admit("linux", 2)) ?? "", /no job is waiting/, "29 seconds after the last good read");
  later(2_000);
  assert.equal(await p.admit("linux", 2), null, "serve gone for longer is unknown, as before");
});

test("without demand, every kind may fill its own slots, so CI never drops to the warm runners", async () => {
  const { pool: p } = pool({ slots: 10, waiting: null });
  for (const slot of [1, 2, 3, 4]) assert.equal(await p.admit("linux", slot), null);
  assert.match((await p.admit("linux", 5)) ?? "", /all 4 of linux's slots/);
});

test("demand is read once for every slot that asks at the same moment", async () => {
  let reads = 0;
  const p = createPool({ slots: () => 5, warm: 1, kinds, now: () => 0, demand: async () => (reads++, new Map()) });
  await Promise.all([p.admit("linux", 1), p.admit("linux", 2), p.admit("light", 1)]);
  assert.equal(reads, 1);
});

test("when quiet hours shrink the pool, idle runners beyond it give their places up, and busy ones finish", async () => {
  const slots = { now: 4 };
  const p = createPool({ slots: () => slots.now, warm: 2, kinds, now: () => 0, demand: async () => new Map() });
  for (const slot of [1, 2]) assert.equal(await p.admit("linux", slot), null);
  for (const slot of [1, 2]) assert.equal(await p.admit("light", slot), null);
  p.started("linux", 1);
  slots.now = 2;
  // Four runners in a pool of two: two must go, and the busy one isn't among them.
  const leaving = [p.surplus("linux", 1), p.surplus("linux", 2), p.surplus("light", 1), p.surplus("light", 2)];
  assert.deepEqual(leaving, [false, true, true, false]);
  assert.match((await p.admit("light", 3)) ?? "", /pool's 2 slots/);
  slots.now = 0;
  assert.match((await p.admit("light", 3)) ?? "", /quiet hours/);
});

test("quiet hours that start within a runner's grace still take it back", async () => {
  const slots = { now: 2 };
  const clock = { now: 0 };
  const p = createPool({ slots: () => slots.now, warm: 2, kinds, now: () => clock.now, demand: async () => new Map() });
  for (const slot of [1, 2]) assert.equal(await p.admit("linux", slot), null);
  clock.now = 5_000;
  slots.now = 1;
  assert.deepEqual([p.surplus("linux", 1), p.surplus("linux", 2)], [true, false]);
});

test("one queued job takes back one warm runner, not every one, and none once the queue is empty", async () => {
  const three = ["warm-a", "warm-b", "busy"].map((name) => ({ name, label: `example-${name}`, slots: 1 }));
  const clock = { now: 0 };
  const waiting = { now: new Map<string, number>() };
  const p = createPool({ slots: () => 2, warm: 1, kinds: three, now: () => clock.now, demand: async () => waiting.now });
  assert.equal(await p.admit("warm-a", 1), null);
  assert.equal(await p.admit("warm-b", 1), null);
  waiting.now = new Map([["busy", 1]]);
  clock.now = 30_000;
  assert.match((await p.admit("busy", 1)) ?? "", /pool's 2 slots are in use/);
  assert.deepEqual([p.surplus("warm-a", 1), p.surplus("warm-b", 1)], [true, false]);

  // The job went elsewhere before warm-a's runner left, so warm-b's stays.
  p.leave("warm-a", 1);
  waiting.now = new Map();
  clock.now = 40_000;
  assert.equal(await p.admit("warm-a", 1), null);
  clock.now = 80_000;
  assert.deepEqual([p.surplus("warm-a", 1), p.surplus("warm-b", 1)], [false, false]);
});

test("a free place is kept for another kind's queued job that's asking, not given to a warm runner that asks first", async () => {
  const three = ["warm-a", "warm-b", "busy"].map((name) => ({ name, label: `example-${name}`, slots: 1 }));
  const p = createPool({ slots: () => 1, warm: 1, kinds: three, now: () => 0, demand: async () => new Map([["busy", 1]]) });
  assert.equal(await p.admit("warm-a", 1), null, "busy hasn't asked yet");
  assert.match((await p.admit("busy", 1)) ?? "", /pool's 1 slots are in use/);
  p.leave("warm-a", 1);
  assert.match((await p.admit("warm-b", 1)) ?? "", /kept for jobs queued for other kinds/);
  assert.equal(await p.admit("busy", 1), null);
});

test("kinds with queued jobs take turns at one slot, the one that took a place less recently first", async () => {
  const two = ["first", "second"].map((name) => ({ name, label: `example-${name}`, slots: 1 }));
  const clock = { now: 0 };
  const p = createPool({ slots: () => 1, warm: 0, kinds: two, now: () => clock.now, demand: async () => new Map([["first", 1], ["second", 1]]) });
  assert.equal(await p.admit("first", 1), null);
  p.started("first", 1);
  clock.now = 55_000;
  assert.match((await p.admit("second", 1)) ?? "", /pool's 1 slots are in use/);
  clock.now = 60_000;
  p.leave("first", 1);
  assert.match((await p.admit("first", 1)) ?? "", /kept for jobs queued for other kinds/);
  assert.equal(await p.admit("second", 1), null);
});

test("demand is judged by its age when it's used, so a read that hangs doesn't keep an old answer", async () => {
  const two = ["warm-a", "busy"].map((name) => ({ name, label: `example-${name}`, slots: 1 }));
  const clock = { now: 0 };
  let reads = 0;
  const demand = () => (reads++ === 0 ? Promise.resolve(new Map([["busy", 1]])) : new Promise<null>(() => {}));
  const p = createPool({ slots: () => 1, warm: 1, kinds: two, now: () => clock.now, demand });
  assert.equal(await p.admit("warm-a", 1), null);
  clock.now = 1_000;
  assert.match((await p.admit("busy", 1)) ?? "", /pool's 1 slots are in use/);
  clock.now = 31_000;
  void p.admit("busy", 1);
  assert.equal(p.surplus("warm-a", 1), false, "the answer is 31 seconds old, so nothing is known to be queued");
});

test("an ask still waiting on a slow demand read contends, however long the read takes", async () => {
  const two = ["first", "second"].map((name) => ({ name, label: `example-${name}`, slots: 1 }));
  const clock = { now: 0 };
  const queued = new Map([["first", 1], ["second", 1]]);
  let answer = (_waiting: Map<string, number>) => {};
  let reads = 0;
  const demand = () => (reads++ === 0 ? Promise.resolve(queued) : new Promise<Map<string, number>>((resolve) => (answer = resolve)));
  const p = createPool({ slots: () => 1, warm: 0, kinds: two, now: () => clock.now, demand });
  assert.equal(await p.admit("first", 1), null);
  p.started("first", 1);
  clock.now = 60_000;
  p.leave("first", 1);
  // Both ask while the read takes 11 seconds, first before second.
  const asks = [p.admit("first", 1), p.admit("second", 1)];
  clock.now = 71_000;
  answer(queued);
  const [first, second] = await Promise.all(asks);
  assert.match(first ?? "", /kept for jobs queued for other kinds/);
  assert.equal(second, null);
});
