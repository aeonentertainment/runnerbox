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
import { firedAlerts } from "./firedAlerts.ts";

// The owner's alert rules and what they fired, in `.server/alerts.json`. Once a minute the rules
// are checked against the last two days of their repositories' jobs, and the reviews done in them,
// each read only while a rule needs it. An alert is news: a rule fires only for a job or review that
// finished after it was turned on (`onSince`) and within the last hour, or since the last check
// when that's longer, so history that arrives late, all at once or out of order fires nothing old.
// `sent` holds each alert that fired, by when what it's about finished, so none fires twice.
const AlertsFile = Schema.Struct({
  v: Schema.Literal(1),
  rules: Schema.Array(AlertRule),
  fired: Schema.Array(FiredAlert),
  // When each enabled rule was turned on. One without, from before this was kept, counts from the next check.
  onSince: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  sent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  checkedAt: Schema.optionalKey(Schema.Number),
  // What older servers kept instead; read and dropped.
  seen: Schema.optionalKey(Schema.Array(Schema.String)),
});
type AlertsFile = typeof AlertsFile.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AlertsFile));
const NONE: AlertsFile = { v: 1, rules: [], fired: [] };
const KEPT_FIRED = 100;
const HOUR_MS = 60 * 60_000;
// The jobs read, for streaks that began before what's new.
const WINDOW_MS = 48 * HOUR_MS;
// How far behind the newest alert sent one is still kept. By what it's about's own time, not the
// clock's, so a clock that jumps ahead and back replays nothing.
const SENT_MS = 24 * HOUR_MS;

// When each enabled rule was turned on: as `before` had it if it was on then, otherwise now.
const turnedOn = (rules: ReadonlyArray<AlertRule>, before: AlertsFile, now: number) => {
  const wasOn = new Set(before.rules.filter((rule) => rule.enabled).map((rule) => rule.id));
  return Object.fromEntries(rules.filter((rule) => rule.enabled).map((rule) => [rule.id, (wasOn.has(rule.id) ? before.onSince?.[rule.id] : undefined) ?? now] as const));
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
    const now = yield* Clock.currentTimeMillis;
    const file = yield* lock.withPermits(1)(read.pipe(Effect.map((kept) => ({ ...kept, rules, onSince: turnedOn(rules, kept, now) })), Effect.tap(write)));
    return view(file, may);
  });

  // The repositories the job rules name, or every one with a log when a rule names none. A log that
  // can't be read leaves only its own repository's jobs out.
  const recentRuns = (rules: ReadonlyArray<AlertRule>, since: number) =>
    Effect.gen(function* () {
      const named = rules.map((rule) => rule.repo);
      const repos = named.includes(null) ? yield* logs.repos.pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])) : [...new Set(named.filter((repo) => repo !== null))];
      // Every record, kept by when it finished, so a job that ran for days still counts. The log's
      // parse is reused while it's unchanged, so this costs a filter.
      const lists = yield* Effect.forEach(repos, (repo) => logs.jobs(repo, 0).pipe(Effect.orElseSucceed(() => [])));
      const recent = lists.flat().filter((record) => record.completedAt !== null && Date.parse(record.completedAt) >= since);
      // Job records alone: no rule reads a verdict, so no samples or events are read for one.
      return recent.map((record) => toJobRun(record, null));
    });

  const pass = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const enabled = (yield* read).rules.filter((rule) => rule.enabled);
    if (enabled.length === 0) return;
    const onRuns = enabled.filter((rule) => rule.kind !== "review_p1");
    const runs = onRuns.length > 0 ? yield* recentRuns(onRuns, now - WINDOW_MS) : [];
    const reviews = enabled.some((rule) => rule.kind === "review_p1") ? yield* store.all : [];
    const fresh = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const { seen: _seen, ...file } = yield* read;
        const onSince = turnedOn(file.rules, file, now);
        const recent = Math.min(now - HOUR_MS, file.checkedAt ?? now);
        const sent = file.sent ?? {};
        const found = firedAlerts({ rules: file.rules, runs, reviews, since: (rule) => Math.max(onSince[rule.id] ?? now, recent), now });
        // Two rules with one ID send one alert.
        const fired = [...new Map(found.filter(({ alert }) => !Object.hasOwn(sent, alert.id)).map((each) => [each.alert.id, each] as const)).values()];
        const kept = [...Object.entries(sent), ...fired.map(({ alert, finishedAt }) => [alert.id, finishedAt] as const)];
        const newest = Math.max(0, ...kept.map(([, at]) => at));
        yield* write({
          ...file,
          fired: [...fired.map(({ alert }) => alert), ...file.fired].slice(0, KEPT_FIRED),
          onSince,
          sent: Object.fromEntries(kept.filter(([, at]) => newest - at < SENT_MS)),
          checkedAt: now,
        });
        return fired.map(({ alert }) => alert);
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
