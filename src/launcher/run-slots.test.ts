import assert from "node:assert/strict";
import { test } from "node:test";
import type { LauncherEvent } from "../tracking/launcher-event.ts";
import { runSlots } from "./run-slots.ts";

// runSlots only returns when draining, so a wait after the given count ends the other tests.
class Stop extends Error {}

// `rooms` answers roomForJob in turn, then there's room. A memory check registered with `every`
// runs once while the container does.
function fakes({
  mintFails = false,
  waitsBeforeStop = 1,
  exitCode = 0,
  jobMs = 0,
  rooms = [] as (string | null)[],
  images = [] as string[],
  releasable = true,
  checksPerRun = 1,
  stopAfterFirst = false,
  // How far the wall clock moves while a job runs, when it isn't jobMs, as when it's set back.
  wallMs = undefined as number | undefined,
} = {}) {
  // `images` answers image() in turn, then stays on its last answer.
  let image = images.shift() ?? "app:1";
  const nextImage = () => (image = images.shift() ?? image);
  const events: string[] = [];
  const recorded: LauncherEvent[] = [];
  const phases: string[] = [];
  const checks: (() => Promise<void>)[] = [];
  let waits = 0;
  let time = 1_700_000_000_000;
  let mono = 0;
  return {
    events,
    recorded,
    phases,
    actions: {
      roomForJob: async () => rooms.shift() ?? null,
      joinLine: () => ({ room: async () => rooms.shift() ?? null, leave: () => {} }),
      release: async (runnerId: number) => {
        events.push(`release ${runnerId}`);
        return releasable;
      },
      every: (_ms: number, check: () => Promise<void>) => {
        checks.push(check);
        return () => void events.push("stop watching");
      },
      mint: async (name: string) => {
        events.push(`mint ${name}`);
        if (mintFails) throw new Error("GitHub returned 401");
        return { runnerId: 7, jitConfig: `registration-for-${name}` };
      },
      image: () => nextImage(),
      runContainer: async (slot: number, registration: string, _image: string) => {
        events.push(`run ${slot} ${registration}`);
        for (const check of checks.splice(0)) for (let tick = 0; tick < checksPerRun; tick++) await check();
        time += wallMs ?? jobMs;
        mono += jobMs;
        return { exitCode, lastLine: null };
      },
      wait: async (ms: number) => {
        events.push(`wait ${ms}`);
        if (++waits >= waitsBeforeStop) throw new Stop();
      },
      now: () => time,
      monotonic: () => mono,
      log: (message: string) => void events.push(`log ${message}`),
      record: (event: LauncherEvent) => void recorded.push(event),
      stopping: () => stopAfterFirst && events.some((event) => event.startsWith("run ")),
      report: (slot: number, phase: string, details: { detail?: string } = {}) =>
        void phases.push([slot, phase, details.detail].filter((part) => part !== undefined).join(" ")),
    },
  };
}

test("each runner gets its own registration, and the next starts after a short wait", async () => {
  const { actions, events } = fakes();
  await assert.rejects(runSlots("box", 1, actions), Stop);

  assert.deepEqual(events, [
    "mint box-1-1700000000",
    "run 1 registration-for-box-1-1700000000",
    "stop watching",
    "release 7",
    "log slot 1: box-1-1700000000 finished (0)",
    "wait 5000",
  ]);
});

test("a failed mint starts no container, waits a minute, and doesn't end the slot", async () => {
  const { actions, events } = fakes({ mintFails: true, waitsBeforeStop: 2 });
  await assert.rejects(runSlots("box", 1, actions), Stop);

  assert.deepEqual(events.filter((event) => event.startsWith("run")), []);
  assert.deepEqual(events.filter((event) => event.startsWith("wait")), ["wait 60000", "wait 60000"]);
  assert.ok(events.includes("log slot 1: could not mint a registration: GitHub returned 401"));
});

test("a fast failure backs off like a failed mint, but a slow one doesn't", async () => {
  const fast = fakes({ exitCode: 255, jobMs: 1_000 });
  await assert.rejects(runSlots("box", 1, fast.actions), Stop);
  assert.equal(fast.events.at(-1), "wait 60000");

  const slow = fakes({ exitCode: 1, jobMs: 600_000 });
  await assert.rejects(runSlots("box", 1, slow.actions), Stop);
  assert.equal(slow.events.at(-1), "wait 5000");
});

test("slots run separately under their own names", async () => {
  const { actions, events } = fakes({ waitsBeforeStop: 2 });
  await assert.rejects(runSlots("box", 2, actions), Stop);

  assert.ok(events.includes("mint box-1-1700000000"));
  assert.ok(events.includes("mint box-2-1700000000"));
});

test("a slot's runner counts as registered only while its container runs", async () => {
  const { actions } = fakes();
  const registered = new Map<number, number>();
  const seen: (number | undefined)[] = [];
  const runContainer = actions.runContainer;
  actions.runContainer = async (slot, registration, image) => {
    seen.push(registered.get(slot));
    return runContainer(slot, registration, image);
  };

  await assert.rejects(runSlots("box", 1, actions, registered), Stop);
  assert.deepEqual(seen, [7]);
  assert.equal(registered.size, 0);
});

test("a slot registers nothing while memory is short, and says so once each way", async () => {
  const { actions, events } = fakes({ rooms: ["the VM is short", "the VM is short"], waitsBeforeStop: 3 });
  await assert.rejects(runSlots("box", 1, actions), Stop);

  assert.deepEqual(events.slice(0, 5), [
    "log slot 1: waiting for memory: the VM is short",
    "wait 15000",
    "wait 15000",
    "log slot 1: memory is back above the floor",
    "mint box-1-1700000000",
  ]);
});

test("an idle runner is removed when memory drops while it waits for a job", async () => {
  const { actions, events } = fakes({ rooms: [null, "the host is short"] });
  await assert.rejects(runSlots("box", 1, actions), Stop);

  assert.ok(events.includes("release 7"));
  assert.ok(events.includes("log slot 1: removed idle box-1-1700000000: the host is short"));
});

test("each runner and each wait for memory becomes one event", async () => {
  const { actions, recorded } = fakes({ rooms: ["the VM is short"], waitsBeforeStop: 2, jobMs: 90_000 });
  await assert.rejects(runSlots("box", 1, actions), Stop);

  assert.deepEqual(
    recorded.map(({ event }) => event),
    ["memory_wait", "runner"],
  );
  assert.deepEqual(recorded[1], {
    event: "runner",
    slot: 1,
    runner: "box-1-1700000000",
    startedAt: "2023-11-14T22:13:20.000Z",
    durationMs: 90_000,
    exitCode: 0,
    released: false,
    image: "app:1",
  });
});

test("an idle runner on an old image is removed so its next job gets the new one", async () => {
  const { actions, events, recorded } = fakes({ images: ["app:1", "app:1", "app:2"] });
  await assert.rejects(runSlots("box", 1, actions), Stop);

  assert.ok(events.includes("release 7"));
  assert.ok(events.includes("log slot 1: removed idle box-1-1700000000: new containers use app:2"));
  assert.equal(recorded.find((event) => event.event === "runner")?.released, "image");
});

test("a runner that refused removal is not asked again while its container runs", async () => {
  const { actions, events } = fakes({ images: ["app:1", "app:1", "app:2"], releasable: false, checksPerRun: 3 });
  await assert.rejects(runSlots("box", 1, actions), Stop);
  const whileRunning = events.slice(0, events.indexOf("stop watching"));
  assert.equal(whileRunning.filter((event) => event === "release 7").length, 1);
});

test("a released runner's quick exit doesn't back off like a broken VM", async () => {
  const { actions, events } = fakes({ images: ["app:1", "app:1", "app:2"], exitCode: 1, jobMs: 40_000 });
  await assert.rejects(runSlots("box", 1, actions), Stop);
  assert.equal(events.at(-1), "wait 5000");
});

test("a wall clock set back during a job doesn't make it look like a broken VM", async () => {
  const { actions, events, recorded } = fakes({ exitCode: 1, jobMs: 120_000, wallMs: -3_600_000 });
  await assert.rejects(runSlots("box", 1, actions), Stop);
  assert.equal(events.at(-1), "wait 5000");
  assert.equal(recorded.find((event) => event.event === "runner")?.durationMs, 120_000);
});

test("a draining slot finishes its runner, registers no other, and returns", async () => {
  const { actions, events } = fakes({ stopAfterFirst: true, waitsBeforeStop: 99 });
  await runSlots("box", 2, actions);
  assert.equal(events.filter((event) => event.startsWith("mint")).length, 2);
  assert.ok(!events.some((event) => event.startsWith("wait")));
});

test("a runner minted after a drain began is removed, never started", async () => {
  const { actions, events } = fakes({ waitsBeforeStop: 99 });
  let draining = false;
  const mint = actions.mint;
  actions.mint = async (name) => {
    const registration = await mint(name);
    draining = true;
    return registration;
  };
  actions.stopping = () => draining;
  await runSlots("box", 1, actions);
  assert.ok(events.includes("release 7"));
  assert.ok(!events.some((event) => event.startsWith("run ")));
});

test("a runner's registration is removed once its container exits", async () => {
  const { actions, events } = fakes();
  await assert.rejects(runSlots("box", 1, actions), Stop);
  const run = events.findIndex((event) => event.startsWith("run "));
  assert.ok(events.indexOf("release 7") > run);
});

test("a slot reports each phase it passes through, for the live state file", async () => {
  // Short of memory once before registering, then short again while its runner has a job.
  const { actions, phases } = fakes({ rooms: ["short", null, "short"], releasable: false, stopAfterFirst: true, waitsBeforeStop: 9 });
  await runSlots("box", 1, actions);
  assert.deepEqual(phases, ["1 waiting short", "1 minting", "1 registered", "1 busy", "1 stopped"]);
});

test("in a pool, a slot registers only once admitted, gives its place back after, and gives way when spare", async () => {
  const { actions, events, phases, recorded } = fakes({ waitsBeforeStop: 3 });
  const asked = ["no job is waiting for example-linux", null];
  const pool = {
    admit: async (slot: number) => (events.push(`admit ${slot}`), asked.shift() ?? null),
    leave: (slot: number) => void events.push(`leave ${slot}`),
    // Spare once its runner is up, as when another kind's job arrives.
    surplus: (_slot: number) => events.some((event) => event.startsWith("run ")),
    kept: (slot: number) => void events.push(`kept ${slot}`),
  };
  await assert.rejects(runSlots("box", 1, { ...actions, pool }), Stop);

  assert.deepEqual(events.slice(0, 4), ["admit 1", "wait 1000", "admit 1", "mint box-1-1700000000"]);
  assert.ok(phases.includes("1 stopped Spare: no job is waiting for example-linux."));
  assert.ok(events.includes("log slot 1: removed idle box-1-1700000000: another kind needs its place in the pool"));
  assert.ok(events.indexOf("leave 1") > events.indexOf("release 7"));
  assert.equal(recorded.find((event) => event.event === "runner")?.released, "surplus");
});

test("a slot waiting for memory gives its place up, before minting, when quiet hours take it", async () => {
  const { actions, events } = fakes({ rooms: ["the host is short"], waitsBeforeStop: 2 });
  let asked = 0;
  const pool = {
    admit: async (slot: number) => (events.push(`admit ${slot}`), asked > 1 ? "quiet hours: the pool has no slots now" : null),
    leave: (slot: number) => void events.push(`leave ${slot}`),
    // Quiet hours start while it waits.
    surplus: (_slot: number) => ++asked > 1,
    kept: () => {},
  };
  await assert.rejects(runSlots("box", 1, { ...actions, pool }), Stop);
  assert.deepEqual(events.filter((event) => !event.startsWith("log")), ["admit 1", "wait 15000", "leave 1", "wait 1000"]);
});
