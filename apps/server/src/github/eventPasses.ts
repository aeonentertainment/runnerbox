import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

// When the relay's GitHub events run a pass early that otherwise waits for its poll: the review
// pass on pull request events (ReviewWatch.ts), the runner queue's look on runner events
// (runners/RunnerQueueEvents.ts). A burst of events runs one pass once it has been quiet for
// EVENT_QUIET. Passes run here are at least `gapMs` apart, EVENT_GAP_MS unless the caller sets its
// own, so events can't make the server read GitHub faster than that. A pass may also return a
// moment to run again, or null for none: a push is reviewed only once it has been quiet for a
// minute, so that pass usually finds a head still settling, returns the soonest moment one will be
// quiet, and one timer runs the pass again just after it. The pass the timer runs sets the next
// timer from what's still settling, so passes follow settle moments, however many repositories
// they're on. Events never cancel the timer: only a pass that finds a new soonest moment replaces
// it, so a steady stream of events can't hold the settle pass off.

const EVENT_QUIET = "1 second";
export const EVENT_GAP_MS = 5_000;
// How long after a head's quiet moment its pass runs, so the pass is sure to find it quiet.
const AFTER_QUIET_MS = 1_000;

type Timer = { readonly at: number; readonly fiber: Fiber.Fiber<void> };

// Runs until its scope closes, which also ends the timer.
export const runEventPasses = <E, R>(events: Stream.Stream<unknown, E, R>, pass: Effect.Effect<number | null>, gapMs = EVENT_GAP_MS) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const lock = yield* Semaphore.make(1);
    let last = Number.NEGATIVE_INFINITY;
    let timer: Timer | null = null;

    // `from` is the timer that's running it, which a pass since may have replaced.
    const run = (from: Timer | null): Effect.Effect<void> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          if (from !== null) {
            if (timer !== from) return;
            timer = null;
          }
          const wait = last + gapMs - (yield* Clock.currentTimeMillis);
          if (wait > 0) yield* Effect.sleep(`${wait} millis`);
          last = yield* Clock.currentTimeMillis;
          const soonest = yield* pass;
          const at = soonest === null ? null : Math.max(soonest + AFTER_QUIET_MS, last + gapMs);
          if (timer?.at === at) return;
          if (timer !== null) yield* Fiber.interrupt(timer.fiber);
          timer = null;
          if (at === null) return;
          const wake = Math.max(0, at - (yield* Clock.currentTimeMillis));
          // The lock keeps the timer from running before it's known as `next.timer`.
          const next: { timer: Timer | null } = { timer: null };
          const fiber = yield* Effect.sleep(`${wake} millis`).pipe(
            Effect.andThen(Effect.suspend(() => run(next.timer))),
            Effect.forkIn(scope),
          );
          next.timer = { at, fiber };
          timer = next.timer;
        }),
      );

    yield* events.pipe(
      Stream.debounce(EVENT_QUIET),
      Stream.runForEach(() => run(null)),
    );
  });
