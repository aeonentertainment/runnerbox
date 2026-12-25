import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

// Runs `consume` over a subscription in a fiber, and returns it once the first event (the
// snapshot) is in, so whatever the test does next reaches the stream. A fixed sleep can lose that
// race on a slow machine.
export const forkOnceOpen = <A, E, R, B, E2, R2>(events: Stream.Stream<A, E, R>, consume: (events: Stream.Stream<A, E, R>) => Effect.Effect<B, E2, R2>) =>
  Effect.gen(function* () {
    const open = yield* Deferred.make<void>();
    const fiber = yield* consume(events.pipe(Stream.tap(() => Deferred.succeed(open, undefined)))).pipe(Effect.forkChild);
    // A stream that ends or fails before its first event would otherwise leave this waiting.
    yield* Effect.raceFirst(Deferred.await(open), Fiber.join(fiber));
    return fiber;
  });
