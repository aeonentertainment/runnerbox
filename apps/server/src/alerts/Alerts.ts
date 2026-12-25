import { join } from "node:path";
import { AlertRule, AlertsError, type AlertsView, FiredAlert, MAX_ALERT_RULES } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { toJobRun } from "../history/jobRun.ts";
import * as StateLogs from "../history/StateLogs.ts";
import * as ReviewStore from "../reviews/ReviewStore.ts";
import { firedAlerts, reviewKey, runKey } from "./firedAlerts.ts";

// The owner's alert rules and what they fired, in `.server/alerts.json`. Once a minute the jobs of
// the last two days, and the reviews that finished in them, are checked against the rules, each
// only while a rule needs it. `seenRuns` and `seenReviews` hold what was already checked, by when it
// was first seen, so each fires at most once, however the history changes in between; one that a
// pass didn't check is dropped, and the next check that does only notes what's there.
const Seen = Schema.Record(Schema.String, Schema.Number);
const AlertsFile = Schema.Struct({
  v: Schema.Literal(1),
  rules: Schema.Array(AlertRule),
  fired: Schema.Array(FiredAlert),
  // Before `seenRuns` and `seenReviews`: every job and review checked, read once as seen now.
  seen: Schema.optionalKey(Schema.Array(Schema.String)),
  seenRuns: Schema.optionalKey(Seen),
  seenReviews: Schema.optionalKey(Seen),
});
type AlertsFile = typeof AlertsFile.Type;
type Seen = typeof Seen.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AlertsFile));
const NONE: AlertsFile = { v: 1, rules: [], fired: [] };
const KEPT_FIRED = 100;
const WINDOW_MS = 2 * 24 * 60 * 60_000;
// Seen this long ago, a job or review is out of the window, which it was in when first seen.
const SEEN_MS = WINDOW_MS + 24 * 60 * 60_000;

// What a pass checked of one kind, `keys`, added to what was seen before, which is dropped once old.
// `null` when the pass didn't check that kind.
const remember = (before: Seen | undefined, keys: ReadonlyArray<string> | null, now: number): Seen | undefined => {
  if (keys === null) return undefined;
  const kept = Object.entries(before ?? {}).filter(([, at]) => now - at < SEEN_MS);
  return Object.fromEntries([...kept, ...keys.filter((key) => !Object.hasOwn(before ?? {}, key)).map((key) => [key, now] as const)]);
};
// The older file's single list, split by kind.
const migrated = (file: AlertsFile, now: number): AlertsFile => {
  if (file.seen === undefined || file.seenRuns !== undefined || file.seenReviews !== undefined) return file;
  const { seen, ...rest } = file;
  const of = (prefix: string) => Object.fromEntries(seen.filter((key) => key.startsWith(prefix)).map((key) => [key, now] as const));
  return { ...rest, seenRuns: of("run:"), seenReviews: of("review:") };
};

export class Alerts extends Context.Service<
  Alerts,
  {
    readonly status: (may: { readonly configure: boolean }) => Effect.Effect<AlertsView, AlertsError>;
    readonly setRules: (rules: ReadonlyArray<AlertRule>, may: { readonly configure: boolean }) => Effect.Effect<AlertsView, AlertsError>;
    // One check, which also runs every minute.
    readonly check: Effect.Effect<void>;
    // Each alert as it fires, for whatever sends alerts beyond the app.
    readonly fired: Stream.Stream<FiredAlert>;
  }
>()("runnerbox/server/alerts/Alerts") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const logs = yield* StateLogs.StateLogs;
  const store = yield* ReviewStore.ReviewStore;
  const path = join(serverDir, "alerts.json");
  const unreadable = () => new AlertsError({ reason: "unreadable" });
  const lock = yield* Semaphore.make(1);
  const firing = yield* PubSub.unbounded<FiredAlert>();

  const read = fs.readFileString(path).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
    Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value) : Effect.succeed(NONE))),
    Effect.mapError(unreadable),
  );
  const write = (file: AlertsFile) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify(file)}\n`)), Effect.mapError(unreadable));
  const view = (file: AlertsFile, may: { readonly configure: boolean }): AlertsView => ({ rules: file.rules, fired: file.fired, canConfigure: may.configure });

  const status = (may: { readonly configure: boolean }) => read.pipe(Effect.map((file) => view(file, may)));

  const setRules = Effect.fn("Alerts.setRules")(function* (rules: ReadonlyArray<AlertRule>, may: { readonly configure: boolean }) {
    if (rules.length > MAX_ALERT_RULES) return yield* new AlertsError({ reason: "too_many" });
    const file = yield* lock.withPermits(1)(read.pipe(Effect.map((kept) => ({ ...kept, rules })), Effect.tap(write)));
    return view(file, may);
  });

  const pass = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const enabled = (yield* read).rules.filter((rule) => rule.enabled);
    const onRuns = enabled.some((rule) => rule.kind !== "review_p1");
    const onReviews = enabled.some((rule) => rule.kind === "review_p1");
    // Job records alone: no rule reads a verdict, so no samples or events are read for one.
    const runs = onRuns ? (yield* Effect.forEach(yield* logs.repos, (repo) => logs.jobs(repo, now - WINDOW_MS))).flat().map((record) => toJobRun(record, null)) : [];
    const reviews = onReviews ? (yield* store.all).filter((review) => review.state === "done" && Date.parse(review.finishedAt ?? review.startedAt) >= now - WINDOW_MS) : [];
    const fresh = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const file = migrated(yield* read, now);
        const isNew = (key: string) => {
          const seen = key.startsWith("run:") ? file.seenRuns : file.seenReviews;
          return seen !== undefined && !Object.hasOwn(seen, key);
        };
        const known = new Set(file.fired.map((alert) => alert.id));
        const fired = firedAlerts({ rules: file.rules, runs, reviews, isNew, now }).filter((alert) => !known.has(alert.id));
        const { seen: _seen, seenRuns: _runs, seenReviews: _reviews, ...rest } = file;
        const seenRuns = remember(file.seenRuns, onRuns ? runs.filter((run) => run.completedAt !== null).map(runKey) : null, now);
        const seenReviews = remember(file.seenReviews, onReviews ? reviews.map(reviewKey) : null, now);
        const next: AlertsFile = { ...rest, fired: [...fired, ...file.fired].slice(0, KEPT_FIRED), ...(seenRuns === undefined ? {} : { seenRuns }), ...(seenReviews === undefined ? {} : { seenReviews }) };
        // Written only when something changed, so a quiet minute, or one with no rules, writes nothing.
        if (JSON.stringify(next) !== JSON.stringify(file) || file.seen !== undefined) yield* write(next);
        return fired;
      }),
    );
    yield* PubSub.publishAll(firing, fresh);
  });
  // A check that fails, with a log unreadable, is tried again in a minute.
  const check = pass.pipe(Effect.ignore);

  yield* Effect.forkScoped(check.pipe(Effect.repeat(Schedule.spaced("1 minute"))));
  return Alerts.of({ status, setRules, check, fired: Stream.fromPubSub(firing) });
});

export const layer = Layer.effect(Alerts, make);
