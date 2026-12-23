import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AccountProblem } from "../threads/provider/ProviderAdapter.ts";
import { type AccountPause, pausedAfter, waitAfter } from "./accountPause.ts";

// Whether reviews wait for the Claude account they run on (accountPause.ts), shared by what starts
// reviews and what tells the owner. In memory: a restart forgets it, and the next try finds out again.
export class ReviewPause extends Context.Service<
  ReviewPause,
  {
    readonly current: Effect.Effect<AccountPause | null>;
    // Whether the pause's next try is due.
    readonly due: (pause: AccountPause) => Effect.Effect<boolean>;
    // How long ago, in milliseconds, the pause's last try failed.
    readonly since: (pause: AccountPause) => Effect.Effect<number>;
    // A review failed on the account named `account`: reviews wait from now.
    readonly failed: (problem: AccountProblem, account: string) => Effect.Effect<void>;
    // The account works, or the pause no longer holds. With `held`, only while it's still that pause.
    readonly lift: (held?: AccountPause) => Effect.Effect<void>;
    // Claude Code reads as signed out on the paused account: reviews wait for a sign-in, and are
    // tried as soon as one is back. Returns the pause as it then is.
    readonly signedOut: (held: AccountPause) => Effect.Effect<AccountPause | null>;
    // For an automatic review about to run: "go" with no pause, "try" when its try is due, which
    // this review then is, else "wait".
    readonly take: Effect.Effect<"go" | "try" | "wait">;
  }
>()("runnerbox/server/reviews/ReviewPause") {}

const monotonicMs = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n));

const make = Effect.sync(() => {
  let pause: AccountPause | null = null;
  return ReviewPause.of({
    current: Effect.sync(() => pause),
    due: (held) => Effect.map(monotonicMs, (now) => now >= held.next),
    since: (held) => Effect.map(monotonicMs, (now) => now - held.failedAt),
    failed: (problem, account) =>
      Effect.gen(function* () {
        pause = pausedAfter(pause, problem, account, yield* Clock.currentTimeMillis, yield* monotonicMs);
      }),
    lift: (held) =>
      Effect.sync(() => {
        if (held === undefined || pause === held) pause = null;
      }),
    signedOut: (held) =>
      Effect.gen(function* () {
        if (pause !== held) return pause;
        pause = { ...held, problem: { kind: "sign_in", resetsAt: null }, next: Math.min(held.next, yield* monotonicMs) };
        return pause;
      }),
    take: Effect.gen(function* () {
      if (pause === null) return "go" as const;
      const now = yield* monotonicMs;
      if (now < pause.next) return "wait" as const;
      pause = { ...pause, next: now + waitAfter(pause.tries) };
      return "try" as const;
    }),
  });
});

export const layer = Layer.effect(ReviewPause, make);
