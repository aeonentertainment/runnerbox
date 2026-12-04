import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AuthStore from "../auth/AuthStore.ts";
import * as CloudLink from "./CloudLink.ts";

// `serve`'s eye on the link. `link` and `unlink` run as processes of their own, and the relay can
// remove the link, so `serve` reads the link and its bounds again every few seconds. Each look ends
// the Connect sessions and credentials the link no longer admits and closes their sockets,
// including ones another process already took out of the file. Every look acts, since another
// process may link and unlink between two of them and leave the files as they were.

const CHECK_EVERY = "3 seconds";

export class LinkWatch extends Context.Service<
  LinkWatch,
  {
    // The live link's `linkedAt`, or null with none; changes when it's made, removed or ended.
    readonly linkedAt: SubscriptionRef.SubscriptionRef<string | null>;
    // Reads the link now and ends what it no longer admits. The watch runs this on its own schedule.
    readonly check: Effect.Effect<void>;
  }
>()("runnerbox/server/cloud/LinkWatch") {}

const make = Effect.gen(function* () {
  const cloud = yield* CloudLink.CloudLink;
  const auth = yield* AuthStore.AuthStore;
  const linkedAt = yield* SubscriptionRef.make<string | null>(null);

  const check = Effect.gen(function* () {
    // A link that can't be read counts as none, as the admitter treats it.
    const now = yield* cloud.state.pipe(Effect.map((current) => current?.linkedAt ?? null), Effect.orElseSucceed(() => null));
    if (now !== (yield* SubscriptionRef.get(linkedAt))) yield* SubscriptionRef.set(linkedAt, now);
    yield* auth.endConnect(yield* cloud.admitter).pipe(
      Effect.catch((error) => Effect.logWarning(`Runnerbox Connect: couldn't end sessions the link no longer admits: ${error.message}`)),
    );
  }).pipe(Effect.withSpan("LinkWatch.check"));

  // The first look happens before anything reads `linkedAt`.
  yield* check;
  yield* check.pipe(Effect.delay(CHECK_EVERY), Effect.forever, Effect.forkScoped);
  return LinkWatch.of({ linkedAt, check });
});

export const layer = Layer.effect(LinkWatch, make);

// Completes once the live link is no longer the one made at `linkedAt`.
export const linkLeaves = (watch: LinkWatch["Service"], linkedAt: string) =>
  SubscriptionRef.changes(watch.linkedAt).pipe(
    Stream.filter((now) => now !== linkedAt),
    Stream.runHead,
  );
