import type { DemandWant } from "runnerbox/src/registrar/protocol.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// The GitHub accounts whose jobs this machine's runner pools wait for, as `up` names them each time
// it asks how many jobs wait (RunnerRegistrar.ts): a kind's org, or its repository's owner. Only a
// pool starts a runner when a job is queued, so these are the accounts whose runner events can
// start one sooner. An account counts while a pool asked about it lately; `up` asks every few
// seconds while it runs, so one that stopped drops out on its own.

const ASKED_WITHIN_MS = 10 * 60_000;

export class PoolScopes extends Context.Service<
  PoolScopes,
  {
    readonly saw: (wants: ReadonlyArray<DemandWant>) => Effect.Effect<void>;
    // Lowercased, as GitHub compares account names.
    readonly accounts: Effect.Effect<ReadonlyArray<string>>;
  }
>()("runnerbox/server/runners/PoolScopes") {}

const make = Effect.sync(() => {
  const askedAt = new Map<string, number>();
  const saw = (wants: ReadonlyArray<DemandWant>) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        for (const want of wants) askedAt.set(("org" in want ? want.org : (want.repo.split("/")[0] ?? "")).toLowerCase(), now);
      }),
    );
  const accounts = Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      for (const [account, at] of askedAt) if (now - at >= ASKED_WITHIN_MS) askedAt.delete(account);
      return [...askedAt.keys()].filter((account) => account !== "");
    }),
  );
  return PoolScopes.of({ saw, accounts });
});

export const layer = Layer.effect(PoolScopes, make);
