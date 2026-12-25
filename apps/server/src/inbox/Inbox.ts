import type { InboxItem, Inbox as InboxView, SinceDay, SinceFacts } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as GitHubSignIn from "../github/GitHubSignIn.ts";
import { machineLookup } from "../history/machineLookup.ts";
import * as StateLogs from "../history/StateLogs.ts";
import { Proposals } from "../proposals/Proposals.ts";
import { PAUSED } from "../reviews/accountPause.ts";
import * as ReviewMemory from "../reviews/ReviewMemory.ts";
import * as ReviewPause from "../reviews/ReviewPause.ts";
import * as Reviews from "../reviews/Reviews.ts";
import * as RunnerState from "../runners/RunnerState.ts";
import { buildInbox, deriveInbox, inboxOrder } from "./derive.ts";
import { withFixes } from "./fixes.ts";
import * as InboxState from "./InboxState.ts";
import { DAY_MS } from "./jobs.ts";
import { isMachineFailure } from "./memoryTrouble.ts";
import { pausedItem, reviewItems } from "./reviewItems.ts";
import { runnerItems } from "./runnerItems.ts";
import serverPackage from "../../package.json" with { type: "json" };
import { releaseRepository } from "../update/releaseRepository.ts";
import type { InboxInput } from "./rules.ts";
import { sinceFacts } from "./since.ts";

// What CI needs from the runner owner, across every repo with a job log, with a headline for the
// home screen, each item's snooze or settle, and the fix a rule proposed for it. See rules.ts for
// the judgement, derive.ts for how it's put together, InboxState.ts for the owner's choices and
// RuleFixes.ts for the fixes. Open pull requests come from the reviews' list, so a failing check
// can say how many it blocks, and whether one is the signed-in user's own. With `reviews` it adds reviewItems.ts's, which monitors and rule fixes never see.
export class Inbox extends Context.Service<
  Inbox,
  {
    // `paused` adds the reviews_paused item to `reviews`' kinds, and `runners` the runner_behind
    // items, for a client that knows them.
    readonly list: (days: number, reviews?: boolean, paused?: boolean, runners?: boolean) => Effect.Effect<InboxView, StateLogs.LogReadError>;
    // The items with their snooze and settle, and what they were derived from, for the server's
    // own rules.
    readonly derived: (days: number, reviews?: boolean) => Effect.Effect<{ readonly input: InboxInput; readonly items: InboxItem[] }, StateLogs.LogReadError>;
    // For Home's one line: what ran since each morning in `days`, newest first.
    readonly since: (days: ReadonlyArray<SinceDay>) => Effect.Effect<SinceFacts, StateLogs.LogReadError>;
  }
>()("runnerbox/server/Inbox") {}

const make = Effect.gen(function* () {
  const logs = yield* StateLogs.StateLogs;
  const runners = yield* RunnerState.RunnerState;
  const state = yield* InboxState.InboxState;
  const reviews = yield* Reviews.Reviews;
  const memory = yield* ReviewMemory.ReviewMemory;
  const pauses = yield* ReviewPause.ReviewPause;
  const proposals = yield* Proposals;
  const signedIn = yield* GitHubSignIn.GitHubSignIn;
  // Without the sign-in, or when GitHub's answer was partial, nothing is counted rather than counted short.
  const openPulls = reviews.heads.pipe(
    Effect.map((heads) => heads ?? undefined),
    Effect.orElseSucceed(() => undefined),
  );

  // Without the sign-in or the kept reviews, there are none, rather than the inbox failing.
  const reviewing = Effect.fn("Inbox.reviewing")(function* (now: number, days: number, withPaused: boolean) {
    const { merged, kept } = yield* reviews.afterMerging.pipe(Effect.orElseSucceed(() => ({ merged: null, kept: [] })));
    const pause = yield* pauses.current;
    const items = reviewItems({ merged, kept, memory: yield* memory.all.pipe(Effect.orElseSucceed(() => [])), now, days, paused: pause === null ? null : `${PAUSED}.` });
    return withPaused && pause !== null ? [pausedItem(pause), ...items] : items;
  });

  // State for an item is attached in one call with every item shown, so a review item's snooze is
  // noted as seen when it's listed; RuleFixes.ts, which lists none, sees it only as not shown lately.
  const derived = Effect.fn("Inbox.derived")(function* (days: number, withReviews = false, withPaused = false, withRunners = false) {
    const now = yield* Clock.currentTimeMillis;
    const since = now - days * DAY_MS;
    const input = {
      now,
      jobs: yield* logs.allJobs(since),
      machine: machineLookup(yield* logs.samples(since)),
      events: yield* logs.events(since),
      installs: yield* runners.current,
      openPulls: yield* openPulls,
      // Who is signed in, so a failure blocking their own pull request needs them. Unknown, it doesn't.
      login: yield* signedIn.status.pipe(
        Effect.map((status) => status.account),
        Effect.orElseSucceed(() => null),
      ),
    };
    const extra = [...(withReviews ? yield* reviewing(now, days, withPaused) : []), ...(withRunners ? runnerItems(input.installs, now, { repository: releaseRepository, version: serverPackage.version }) : [])];
    const all = extra.length > 0 ? [...deriveInbox(input), ...extra].toSorted(inboxOrder) : deriveInbox(input);
    return { input, items: yield* state.attach(all) };
  });

  // The facts for Home's line about each morning's day a client names, from the oldest morning on.
  const since = Effect.fn("Inbox.since")(function* (days: ReadonlyArray<SinceDay>) {
    const oldest = Math.min(...days.map((day) => Date.parse(day.from)));
    const input = {
      jobs: yield* logs.allJobs(oldest),
      openPulls: yield* openPulls,
      login: yield* signedIn.status.pipe(
        Effect.map((status) => status.account),
        Effect.orElseSucceed(() => null),
      ),
    };
    return sinceFacts(input, days);
  });

  const list = Effect.fn("Inbox.list")(function* (days: number, withReviews = false, withPaused = false, withRunners = false) {
    const { input, items } = yield* derived(days, withReviews, withPaused, withRunners);
    // Proposals are read only when an item could have a rule's fix.
    const open = items.some(isMachineFailure)
      ? yield* proposals.list.pipe(Effect.catch((error) => Effect.logWarning(`inbox: listed without fixes: ${error.why}`).pipe(Effect.as([]))))
      : [];
    return buildInbox(input, days, withFixes(items, open));
  });

  return Inbox.of({ list, derived, since });
});

export const layer = Layer.effect(Inbox, make);
