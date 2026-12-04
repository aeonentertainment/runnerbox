import type { GitHubEvent } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { runEventPasses } from "../github/eventPasses.ts";
import * as GitHubEvents from "../github/GitHubEvents.ts";
import * as RunnerQueue from "./RunnerQueue.ts";
import * as RunnerState from "./RunnerState.ts";

// A job queued for one of this machine's live labels, in an installation it gets runner events for
// (GitHubEventSubscriptions.ts), makes the runner queue look at GitHub now rather than at its next
// poll, so a pool hears of the job sooner. The event is a trigger only: the look reads GitHub as a
// poll does, and nothing in the event decides what runs, so one that's wrong or never comes costs
// only the wait. Looks run on the review pass's scheduler (eventPasses.ts): a burst makes one.

// Twice the reviews' gap, since one look can read GitHub up to 120 times on a busy org. Each look
// also puts the poll off, so looks and polls take turns: at most 6 a minute in all.
export const LOOK_GAP_MS = 10_000;

// The live labels are read again at most this often, so a burst of events doesn't read the
// installs' state file once each.
const LABELS_FRESH_MS = 2_000;

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const queue = yield* RunnerQueue.RunnerQueue;
    const events = yield* GitHubEvents.GitHubEvents;
    const runnerState = yield* RunnerState.RunnerState;
    let known: { readonly at: number; readonly labels: ReadonlySet<string> } = { at: Number.NEGATIVE_INFINITY, labels: new Set() };
    const liveLabels = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (now - known.at < LABELS_FRESH_MS) return known.labels;
      const installs = yield* runnerState.current.pipe(Effect.orElseSucceed(() => []));
      known = { at: now, labels: new Set(installs.filter((install) => !install.stale).flatMap((install) => install.kinds.map((kind) => kind.label.toLowerCase()))) };
      return known.labels;
    });
    const forLiveLabel = (event: GitHubEvent) =>
      event._tag !== "workflowJob" || event.action !== "queued" ? Effect.succeed(false) : liveLabels.pipe(Effect.map((labels) => event.job.labels.some((label) => labels.has(label.toLowerCase()))));
    yield* Effect.forkScoped(runEventPasses(events.events.pipe(Stream.filterEffect(forLiveLabel)), queue.look.pipe(Effect.as(null)), LOOK_GAP_MS));
  }),
);
