import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { GitHubEvent } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import * as GitHubEvents from "../github/GitHubEvents.ts";
import { layerCore } from "../server.ts";
import { makeFakeProvider } from "../testing/FakeProvider.ts";
import { writeFixtures } from "../testing/fixtures.ts";
import * as QueueConfig from "./QueueConfig.ts";
import * as RunnerQueue from "./RunnerQueue.ts";
import * as RunnerQueueEvents from "./RunnerQueueEvents.ts";

// The runner queue on a fake clock, over the fixtures' live install (labels example-linux and
// example-docker) and job history, against a stand-in for GitHub's Actions API on a real socket.
// The poll runs every 30 seconds; events come from a stand-in for GitHubEvents, so these tests
// are about what an event the server already accepted does to the queue. The install's state
// goes stale 45 seconds after it was written, so each test stays well inside that.

const POLL_MS = 30_000;
// The stand-in answers on a real socket, so a look the fake clock started needs real time to finish.
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits in real time, without moving the fake clock, for `check` to hold.
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let tries = 0; tries < 200 && !(await check()); tries++) await settle(25);
  assert.ok(await check());
};

async function standInGitHub() {
  // `down` answers every look with a 502, as GitHub having trouble; `limited` with a 429 that asks
  // for 10 minutes. `remaining` is the hourly budget left of 5000. While `hold` is set, replies wait
  // for `release`, so a test can keep a look in flight.
  const script = { queued: false, down: false, limited: false, remaining: 4000, hold: false };
  const looks: string[] = [];
  const held: Array<() => void> = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    if (path.startsWith("/repos/owner/name/actions/runs?status=queued")) looks.push(path);
    const reply = () => answer(path, response);
    if (script.hold) held.push(reply);
    else reply();
  });
  const answer = (path: string, response: ServerResponse) => {
    if (script.down) return void response.writeHead(502).end("{}");
    if (script.limited) return void response.writeHead(429, { "retry-after": "600" }).end("{}");
    const rate = { "x-ratelimit-remaining": String(script.remaining), "x-ratelimit-limit": "5000", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600), "content-type": "application/json" };
    const body = path.startsWith("/repos/owner/name/actions/runs?status=queued")
      ? { workflow_runs: script.queued ? [{ id: 1, created_at: "2026-11-15T12:00:00Z" }] : [] }
      : path.includes("/actions/runs?")
        ? { workflow_runs: [] }
        : path.startsWith("/repos/owner/name/actions/runs/1/jobs")
          ? { jobs: [{ name: "test", workflow_name: "ci", status: "queued", labels: ["self-hosted", "example-linux"], created_at: "2026-11-15T12:00:00Z", html_url: "https://github.com/owner/name/actions/runs/1/job/11" }] }
          : null;
    response.writeHead(body === null ? 404 : 200, rate).end(JSON.stringify(body ?? {}));
  };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const release = () => {
    script.hold = false;
    for (const reply of held.splice(0)) reply();
  };
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, script, looks, release, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function start() {
  const github = await standInGitHub();
  const stateDir = await mkdtemp(join(tmpdir(), "rbx-qev-"));
  const now = Date.now();
  await writeFixtures(stateDir, now);
  const reportEnvPath = join(stateDir, "report.env");
  await writeFile(reportEnvPath, "GITHUB_TOKEN=not-a-real-token\n", { mode: 0o600 });
  const events = Effect.runSync(Queue.unbounded<GitHubEvent>());
  let sent = 0;
  let taken = 0;
  const heard = Layer.succeed(GitHubEvents.GitHubEvents, GitHubEvents.GitHubEvents.of({ receive: () => Effect.void, events: Stream.fromQueue(events).pipe(Stream.tap(() => Effect.sync(() => void (taken += 1)))) }));
  const clock = Layer.effectContext(Layer.build(TestClock.layer()).pipe(Effect.tap((context) => TestClock.setTime(now).pipe(Effect.provide(context)))));
  const queue = QueueConfig.layerTest({ apiBase: github.apiBase, reportEnvPath, timing: { pollMs: POLL_MS, slowMs: 120_000, maxBackoffMs: 300_000, idleMs: 60_000, checkMs: 1_000 } });
  const core = layerCore({ stateDir, host: "127.0.0.1", port: 1, provider: makeFakeProvider({ turns: [], available: false }).layer, queue }).pipe(Layer.provide(clock));
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(clock, RunnerQueueEvents.layer.pipe(Layer.provide(Layer.mergeAll(clock, heard)), Layer.provideMerge(core))), scope));
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const runnerQueue = Context.get(context, RunnerQueue.RunnerQueue);
  return {
    github,
    // What a pool hears when it asks, which also keeps the poll going, as a pool's asking does.
    demand: () => run(runnerQueue.demand),
    // Sends events, and waits until the queue's listener has taken them, before the clock moves on.
    send: async (event: GitHubEvent, times = 1) => {
      sent += times;
      await run(Effect.forEach(Array.from({ length: times }), () => Queue.offer(events, event)));
      await until(() => taken === sent);
    },
    // Sends an event without waiting for it to be taken: the stream takes none while a look waits
    // out its gap.
    offer: (event: GitHubEvent) => {
      sent += 1;
      return run(Queue.offer(events, event));
    },
    // Moves the fake clock on a tenth of a second at a time, or `stepMs`, letting each look finish.
    seconds: async (count: number, stepMs = 100) => {
      for (let step = 0; step < (count * 1000) / stepMs; step += 1) {
        await run(TestClock.adjust(`${stepMs} millis`));
        await settle();
      }
    },
    // Moves the fake clock on as `seconds` does until GitHub has been looked at `count` times, for
    // at most `within` seconds, so a loaded machine finishing a look late doesn't fail the test.
    looked: async (count: number, within: number) => {
      for (let tenth = 0; tenth < within * 10 && github.looks.length < count; tenth += 1) {
        await run(TestClock.adjust("100 millis"));
        await settle();
      }
      await settle(200);
      return github.looks.length;
    },
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await github.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

const queued = (labels: ReadonlyArray<string>, action: "queued" | "completed" = "queued"): GitHubEvent => ({
  _tag: "workflowJob",
  installationId: 1,
  account: "owner",
  repository: "owner/name",
  private: true,
  action,
  job: { id: 11, runId: 1, labels, runnerName: null, createdAt: "2026-11-15T12:00:00Z", startedAt: null, completedAt: null },
});

test("a job queued for a live label is in a pool's demand a second after its event, not at the next poll", async () => {
  const subject = await start();
  try {
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll");
    await until(async () => (await subject.demand()) !== null);
    assert.deepEqual(await subject.demand(), []);

    subject.github.script.queued = true;
    await subject.send(queued(["self-hosted", "Example-Linux"]));
    assert.equal(await subject.looked(2, 2), 2, "one look for the event, nearly 30 seconds before the next poll");
    await until(async () => (await subject.demand())?.length === 1);
    assert.deepEqual(await subject.demand(), [{ repo: "owner/name", workflow: "ci", job: "test", label: "example-linux", since: "2026-11-15T12:00:00Z", url: "https://github.com/owner/name/actions/runs/1/job/11" }]);
  } finally {
    await subject.close();
  }
});

test("a burst of 200 events makes one look, and a steady stream of them makes no more than one when it stops", async () => {
  const subject = await start();
  try {
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll");
    await subject.send(queued(["example-linux"]), 200);
    assert.equal(await subject.looked(2, 3), 2, "the poll and one look for the burst");
    await subject.seconds(1);
    assert.equal(subject.github.looks.length, 2);
    // 20 more, half a second apart: never quiet for a second, so no look until they stop.
    for (let each = 0; each < 20; each += 1) {
      await subject.send(queued(["example-linux"]));
      await subject.seconds(0.5);
    }
    assert.equal(subject.github.looks.length, 2);
    assert.equal(await subject.looked(3, 3), 3);
  } finally {
    await subject.close();
  }
});

test("an event for a label this machine doesn't run, a job that isn't queued, or a queue nobody watches, makes no look", async () => {
  const subject = await start();
  try {
    await subject.send(queued(["example-linux"]));
    await subject.seconds(3);
    assert.equal(subject.github.looks.length, 0, "nobody watches, so not even the poll looks");

    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the poll, once a pool asks");
    await subject.send(queued(["ubuntu-24.04"]));
    await subject.send(queued(["example-linux"], "completed"));
    await subject.seconds(3);
    assert.equal(subject.github.looks.length, 1);
  } finally {
    await subject.close();
  }
});

test("while the poll backs off after GitHub failed, an event makes no look", async () => {
  const subject = await start();
  try {
    subject.github.script.down = true;
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1);
    subject.github.script.down = false;
    await subject.send(queued(["example-linux"]));
    await subject.seconds(3);
    assert.equal(subject.github.looks.length, 1, "the backoff holds, as it does for the poll");
  } finally {
    await subject.close();
  }
});

test("a wait GitHub gives an event's look holds the poll too", async () => {
  const subject = await start();
  try {
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll");
    subject.github.script.limited = true;
    await subject.send(queued(["example-linux"]));
    assert.equal(await subject.looked(2, 3), 2, "the event's look, told to wait 10 minutes");
    subject.github.script.limited = false;
    await subject.seconds(40, 1_000);
    assert.equal(subject.github.looks.length, 2, "the poll, due at 30 seconds, waits too");
  } finally {
    await subject.close();
  }
});

test("an event's look that GitHub fails puts the poll into its backoff", async () => {
  const subject = await start();
  try {
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll");
    subject.github.script.down = true;
    await subject.send(queued(["example-linux"]));
    assert.equal(await subject.looked(2, 3), 2, "the event's look, answered with a 502");
    subject.github.script.down = false;
    await subject.seconds(40, 1_000);
    assert.equal(subject.github.looks.length, 2, "the poll backs off a minute rather than looking at 30 seconds");
  } finally {
    await subject.close();
  }
});

test("an event's look waiting behind a poll that GitHub tells to wait doesn't look", async () => {
  const subject = await start();
  try {
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll");
    await subject.seconds(29, 1_000);
    subject.github.script.hold = true;
    subject.github.script.limited = true;
    assert.equal(await subject.looked(2, 3), 2, "the poll at 30 seconds, its reply held");
    await subject.send(queued(["example-linux"]));
    await subject.seconds(1.5);
    subject.github.release();
    await settle(200);
    subject.github.script.limited = false;
    await subject.seconds(3);
    assert.equal(subject.github.looks.length, 2, "the look that waited for the poll sees its wait");
  } finally {
    await subject.close();
  }
});

test("events more than a second apart make a look at most every 10 seconds, not one each", async () => {
  const subject = await start();
  try {
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll");
    for (let each = 0; each < 6; each += 1) {
      await subject.offer(queued(["example-linux"]));
      await subject.seconds(2);
    }
    await subject.seconds(1);
    await settle(200);
    assert.equal(subject.github.looks.length, 3, "the poll, a look at once and one 10 seconds later");
  } finally {
    await subject.close();
  }
});

test("with less than half the hourly budget left, an event makes no look", async () => {
  const subject = await start();
  try {
    subject.github.script.remaining = 2_000;
    await subject.demand();
    assert.equal(await subject.looked(1, 2), 1, "the first poll, which sees 2000 of 5000 left");
    await subject.send(queued(["example-linux"]));
    await subject.seconds(3);
    assert.equal(subject.github.looks.length, 1, "left for the poll, reviews and Move CI");
  } finally {
    await subject.close();
  }
});
