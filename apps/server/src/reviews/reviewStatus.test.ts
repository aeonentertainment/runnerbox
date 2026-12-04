import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import * as QueueConfig from "../runners/QueueConfig.ts";
import type { CommitStatus } from "./pullStatus.ts";
import * as ReviewStatus from "./ReviewStatus.ts";

// The statuses passes send, on a fake clock, against a stand-in for GitHub's status endpoint that
// takes them, fails with 502 (`down`) or refuses them with 403 (`refused`).

const WAITING: CommitStatus = { state: "pending", description: "Waiting" };
const sha = (index: number) => (0x2000 + index).toString(16).padStart(40, "0");
const head = (index: number) => ({ repo: "owner/name", number: index, sha: sha(index), base: "main" });

async function start() {
  const github = { mode: "ok" as "ok" | "down" | "refused", asks: 0 };
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      github.asks += 1;
      response.writeHead(github.mode === "ok" ? 201 : github.mode === "down" ? 502 : 403, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const apiBase = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  const queue = QueueConfig.layerTest({ apiBase, reportEnvPath: "/nonexistent/report.env", timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } });
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(TestClock.layer(), ReviewStatus.layer.pipe(Layer.provide(queue))), scope));
  const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const statuses = Context.get(context, ReviewStatus.ReviewStatus);
  // One pass that saw `heads`, each waiting for a review, with the status on where `on` says.
  const pass = async (heads: ReadonlyArray<ReturnType<typeof head>>, on = true) => {
    for (const each of heads) await run(statuses.claim(each, WAITING, false));
    await run(statuses.settle("token", heads, () => on));
  };
  return {
    github,
    pass,
    later: (minutes: number) => run(TestClock.adjust(`${minutes * 60_000} millis`)),
    forbidden: () => run(statuses.forbidden),
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("passes ask GitHub for at most 30 statuses a minute, however often they run", async () => {
  const subject = await start();
  try {
    const heads = Array.from({ length: 121 }, (_, index) => head(index));
    const asked: number[] = [];
    for (let minute = 0; minute < 5; minute += 1) {
      // Passes every few seconds, as pull request events run them, add nothing within the minute.
      for (let pass = 0; pass < 3; pass += 1) {
        await subject.pass(heads);
        asked.push(subject.github.asks);
      }
      await subject.later(1);
    }
    assert.deepEqual(asked, [30, 30, 30, 60, 60, 60, 90, 90, 90, 120, 120, 120, 121, 121, 121]);
  } finally {
    await subject.close();
  }
});

test("a status GitHub fails to set waits 1, 2, then 4 minutes before it's asked again, however many passes run", async () => {
  const subject = await start();
  try {
    subject.github.mode = "down";
    const asked: number[] = [];
    // A pass every half minute for eight minutes: asked at 0, 1, 3 and 7.
    for (let half = 0; half < 16; half += 1) {
      await subject.pass([head(0)]);
      asked.push(subject.github.asks);
      await subject.later(0.5);
    }
    assert.deepEqual(asked, [1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4]);
  } finally {
    await subject.close();
  }
});

test("a repository where GitHub refuses every status twice in a row isn't asked again until the status is turned off and on", async () => {
  const subject = await start();
  try {
    subject.github.mode = "refused";
    const heads = [head(0), head(1)];
    await subject.pass(heads);
    await subject.later(1);
    await subject.pass(heads);
    assert.deepEqual([subject.github.asks, await subject.forbidden()], [4, ["owner/name"]]);
    await subject.later(30);
    await subject.pass(heads);
    assert.equal(subject.github.asks, 4);

    subject.github.mode = "ok";
    await subject.pass(heads, false);
    await subject.pass(heads);
    assert.deepEqual([subject.github.asks, await subject.forbidden()], [6, []]);
  } finally {
    await subject.close();
  }
});
