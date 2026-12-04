import type { QueueView, RunningJob, WaitingJob } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { createGitHubReader } from "../github/githubReader.ts";
import { GitHubSignIn } from "../github/GitHubSignIn.ts";
import { readReportToken } from "../github/reportToken.ts";
import * as StateLogs from "../history/StateLogs.ts";
import { afterPoll, type Outcome, reposToPoll, runIds, runningJobs, usualTimes, waitingJobs } from "./queueRules.ts";
import { QueueConfig } from "./QueueConfig.ts";
import * as RunnerState from "./RunnerState.ts";
import * as ToolReleases from "./ToolReleases.ts";

const DAY_MS = 86_400_000;
// A repo counts as active by its newest job in this window, for choosing which to poll.
const ACTIVE_DAYS = 14;
const OFF: QueueView = { status: "off", reason: null, waiting: [], running: [], resumesAt: null, reposLeftOut: 0, runsLeftOut: 0, checkedAt: null };

// The jobs GitHub has queued for this machine's labels, and the ones its runners are running. It calls GitHub only while someone watches
// `changes`, and for a minute after the last one leaves, with the read-only token from report.env,
// or else the server's GitHub App sign-in.
export class RunnerQueue extends Context.Service<
  RunnerQueue,
  {
    readonly changes: Stream.Stream<QueueView>;
    // The jobs waiting for this machine's labels, for an install with a pool, or null when the last
    // good look is too old or there's none. Asking counts as watching, so the poll keeps going.
    readonly demand: Effect.Effect<ReadonlyArray<{ readonly repo: string; readonly label: string }> | null>;
    // Looks at GitHub now, as the next poll would, so a pool hears of a queued job sooner
    // (RunnerQueueEvents.ts), and puts the next poll off by its usual pace. Only while someone
    // watches and the last look left the poll at its usual pace with at least half the token's
    // hourly budget: never while GitHub asked it to wait, its budget is short or it's backing off.
    readonly look: Effect.Effect<void>;
  }
>()("runnerbox/server/RunnerQueue") {}

// A look older than this is too stale to size a pool by.
const DEMAND_FRESH_MS = 120_000;
// An early look needs at least this share of the token's hourly budget left, so events never
// spend the half that reviews and Move CI also read from.
const EARLY_BUDGET_SHARE = 0.5;

const make = Effect.gen(function* () {
  const config = yield* QueueConfig;
  const logs = yield* StateLogs.StateLogs;
  const runnerState = yield* RunnerState.RunnerState;
  const releases = yield* ToolReleases.ToolReleases;
  const signedIn = yield* GitHubSignIn;
  const github = createGitHubReader(config.apiBase);
  const view = yield* SubscriptionRef.make(OFF);
  const watchers = yield* Ref.make(0);
  const lastLeft = yield* Ref.make(Number.NEGATIVE_INFINITY);
  const failures = yield* Ref.make(0);
  const lastRefusal = yield* Ref.make<string | null>(null);
  // One look at a time, whether the poll's or an early one. Each sets when the poll may look next,
  // from what it found: the usual pace, or the wait GitHub or a backoff asked for. Both kinds of look
  // read these under the lock, so neither can run past a wait the other was just given.
  const looking = yield* Semaphore.make(1);
  let nextAt = Number.NEGATIVE_INFINITY;
  let earlyAllowed = true;
  const { timing } = config;

  // The repos with job history, the most recently active first, and each job's and step's usual time.
  const activity = Effect.gen(function* () {
    const since = (yield* Clock.currentTimeMillis) - ACTIVE_DAYS * DAY_MS;
    const repos = yield* logs.repos;
    const each = yield* Effect.forEach(repos, (repo) => logs.jobs(repo, since).pipe(Effect.map((jobs) => ({ repo, jobs }))));
    return {
      repos: each.map(({ repo, jobs }) => ({ repo, lastAt: Math.max(0, ...jobs.map((job) => Date.parse(job.createdAt))) })),
      usual: usualTimes(each.flatMap(({ jobs }) => jobs)),
    };
  }).pipe(Effect.orElseSucceed(() => ({ repos: [], usual: usualTimes([]) })));

  // One look at GitHub. Returns how long to wait before the next.
  const poll = Effect.gen(function* () {
    const fromFile = yield* Effect.promise(() => readReportToken(config.reportEnvPath));
    const signInToken = "refused" in fromFile && signedIn.app !== null ? yield* signedIn.token.pipe(Effect.orElseSucceed(() => null)) : null;
    const read = signInToken !== null ? { token: signInToken } : "refused" in fromFile ? { refused: `${fromFile.refused}, and the server isn't signed in to GitHub` } : fromFile;
    if ("refused" in read) {
      if ((yield* Ref.get(lastRefusal)) !== read.refused) yield* Effect.logWarning(`queue: not checking GitHub: ${read.refused}`);
      yield* Ref.set(lastRefusal, read.refused);
      yield* SubscriptionRef.set(view, OFF);
      return timing.pollMs;
    }
    yield* Ref.set(lastRefusal, null);
    const installs = yield* runnerState.current.pipe(Effect.orElseSucceed(() => []));
    const live = installs.filter((install) => !install.stale);
    const labels = new Set(live.flatMap((install) => install.kinds.map((kind) => kind.label)));
    const runners = new Set(live.flatMap((install) => install.kinds.flatMap((kind) => kind.slots.flatMap((slot) => (slot.runner ? [slot.runner] : [])))));
    const known = yield* activity;
    const { repos, leftOut } = reposToPoll(known.repos);

    let outcome: Outcome = { kind: "ok", budget: null };
    const waiting: WaitingJob[] = [];
    const running: RunningJob[] = [];
    let runsLeftOut = 0;
    let forbidden = 0;
    // A failed reply ends this look; the rest of the repos wait for the next. A repo that refuses the
    // token for itself is skipped, and the others are still asked.
    const fetch = (path: string) =>
      Effect.promise(() => github.get(path, read.token)).pipe(
        Effect.map((reply) => {
          if (reply.kind === "ok") outcome = { kind: "ok", budget: reply.budget ?? (outcome.kind === "ok" ? outcome.budget : null) };
          else if (reply.kind === "limited") outcome = { kind: "limited", untilMs: reply.untilMs };
          else if (reply.kind === "refused") outcome = { kind: "refused", status: reply.status };
          else if (reply.kind === "error") outcome = { kind: "error", message: reply.message };
          return reply;
        }),
      );
    // With no runner labels live, nothing could match, so GitHub isn't asked.
    if (labels.size > 0) {
      polling: for (const repo of repos) {
        const queued = yield* fetch(`repos/${repo}/actions/runs?status=queued&per_page=20`);
        if (queued.kind === "forbidden") forbidden += 1;
        if (queued.kind === "missing" || queued.kind === "forbidden") continue;
        if (queued.kind !== "ok") break polling;
        const inProgress = yield* fetch(`repos/${repo}/actions/runs?status=in_progress&per_page=20`);
        if (inProgress.kind === "missing" || inProgress.kind === "forbidden") continue;
        if (inProgress.kind !== "ok") break polling;
        const runs = runIds(repo, queued.body, inProgress.body);
        runsLeftOut += runs.leftOut;
        for (const id of runs.ids) {
          const reply = yield* fetch(`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`);
          if (reply.kind === "missing" || reply.kind === "forbidden") continue;
          if (reply.kind !== "ok") break polling;
          waiting.push(...waitingJobs(repo, reply.body, labels));
          running.push(...runningJobs(repo, reply.body, runners, runs.refs.get(id) ?? null, known.usual));
        }
      }
      if (repos.length > 0 && forbidden === repos.length) outcome = { kind: "forbidden" };
    }
    github.prune();
    // The tools' release dates ride on a good look at the normal pace, cached for a day, so they
    // never spend a budget that's already short.
    if (outcome.kind === "ok" && (!outcome.budget || outcome.budget.remaining / outcome.budget.limit >= 0.25)) {
      yield* releases.refresh(read.token, installs.flatMap((install) => install.kinds.flatMap((kind) => kind.tools ?? [])));
    }

    const now = yield* Clock.currentTimeMillis;
    const next = afterPoll(outcome, yield* Ref.get(failures), timing, now);
    yield* Ref.set(failures, next.failures);
    const budget = outcome.kind === "ok" ? outcome.budget : null;
    earlyAllowed = next.status === "watching" && next.failures === 0 && (budget === null || budget.remaining / budget.limit >= EARLY_BUDGET_SHARE);
    const previous = yield* SubscriptionRef.get(view);
    yield* SubscriptionRef.set(view, {
      status: next.status,
      reason: next.reason,
      resumesAt: next.resumesAt,
      // A failed look keeps the last list it had rather than showing nothing waiting.
      waiting: outcome.kind === "ok" ? waiting.toSorted((a, b) => Date.parse(a.since) - Date.parse(b.since)) : previous.waiting,
      running: outcome.kind === "ok" ? running : (previous.running ?? []),
      reposLeftOut: leftOut,
      runsLeftOut: outcome.kind === "ok" ? runsLeftOut : previous.runsLeftOut,
      checkedAt: outcome.kind === "ok" ? new Date(now).toISOString() : previous.checkedAt,
    });
    return next.delayMs;
  });

  const watched = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    return (yield* Ref.get(watchers)) > 0 || now - (yield* Ref.get(lastLeft)) < timing.idleMs;
  });

  // Looks, and sets when the poll may look next. Run under the lock.
  const lookAndWait = Effect.gen(function* () {
    const delayMs = yield* poll;
    nextAt = (yield* Clock.currentTimeMillis) + delayMs;
  });

  // The poll looks once it's due and someone watches, and checks again at least every `checkMs`,
  // so an early look that put it off, or a watcher arriving, is seen in time.
  yield* Effect.forkScoped(
    Effect.forever(Effect.gen(function* () {
      const watching = yield* watched;
      yield* looking.withPermits(1)(Effect.gen(function* () {
        if (watching && (yield* Clock.currentTimeMillis) >= nextAt) yield* lookAndWait;
      }));
      const untilDue = nextAt - (yield* Clock.currentTimeMillis);
      yield* Effect.sleep(watching ? Math.max(1, Math.min(timing.checkMs, untilDue)) : timing.checkMs);
    })),
  );

  const changes = Stream.unwrap(
    Effect.gen(function* () {
      yield* Effect.acquireRelease(Ref.update(watchers, (count) => count + 1), () =>
        Effect.gen(function* () {
          yield* Ref.set(lastLeft, yield* Clock.currentTimeMillis);
          yield* Ref.update(watchers, (count) => count - 1);
        }),
      );
      return SubscriptionRef.changes(view);
    }),
  );

  const demand = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.set(lastLeft, now);
    const { status, waiting, checkedAt } = yield* SubscriptionRef.get(view);
    if (status === "off" || checkedAt === null || now - Date.parse(checkedAt) > DEMAND_FRESH_MS) return null;
    return waiting;
  });

  const look = looking.withPermits(1)(Effect.gen(function* () {
    if ((yield* watched) && earlyAllowed) yield* lookAndWait;
  }));

  return RunnerQueue.of({ changes, demand, look });
});

export const layer = Layer.effect(RunnerQueue, make);
