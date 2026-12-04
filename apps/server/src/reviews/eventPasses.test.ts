import assert from "node:assert/strict";
import { test } from "node:test";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { runEventPasses } from "./eventPasses.ts";

// When events run passes, on a fake clock. Each stand-in pass notes when it ran and answers with
// the soonest of `quietAt` still ahead, as a pass finding heads on many repositories still settling.

async function start(quietAt: ReadonlyArray<number>) {
  const ran: number[] = [];
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(TestClock.layer(), scope));
  const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const events = await run(Queue.unbounded<string>());
  const pass = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    ran.push(now / 1000);
    const ahead = quietAt.map((second) => second * 1000).filter((at) => at > now);
    return ahead.length === 0 ? null : Math.min(...ahead);
  });
  await run(runEventPasses(Stream.fromQueue(events), pass).pipe(Effect.provideService(Scope.Scope, scope), Effect.forkIn(scope)));
  const seconds = (count: number) => run(TestClock.adjust(`${count * 1000} millis`));
  return {
    ran,
    event: () => run(Queue.offer(events, "event")),
    seconds,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

test("heads settling at different moments run one pass a second after each, never two within 5 seconds", async () => {
  // Heads on several repositories, quiet at 20, 22, 40, 41 and 90 seconds.
  const subject = await start([20, 22, 40, 41, 90]);
  try {
    await subject.event();
    for (let second = 0; second < 120; second += 1) await subject.seconds(1);
    // The event's pass at 1. Then 21 for the head quiet at 20; the one quiet at 22 waits for 26, 5
    // seconds after; 41 for 40, which also finds 41 quiet; 91 for 90; nothing after.
    assert.deepEqual(subject.ran, [1, 21, 26, 41, 91]);
  } finally {
    await subject.close();
  }
});

test("a stream of events less than a second apart doesn't hold the settle pass off", async () => {
  const subject = await start([30]);
  try {
    await subject.event();
    await subject.seconds(2);
    assert.deepEqual(subject.ran, [1]);
    // An event every half second from 2 to 59.5: the burst never goes quiet, so it runs no pass of its
    // own, but the timer the first pass set still runs at 31.
    for (let half = 0; half < 116; half += 1) {
      await subject.event();
      await subject.seconds(0.5);
    }
    assert.deepEqual(subject.ran, [1, 31]);
    // Once the burst goes quiet, it runs its pass.
    await subject.seconds(2);
    assert.deepEqual(subject.ran, [1, 31, 60.5]);
  } finally {
    await subject.close();
  }
});
