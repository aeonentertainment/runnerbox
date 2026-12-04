import { join } from "node:path";
import type { GitHubEvent, Review, ReviewError, ReviewsView } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as GitHub from "../github/GitHub.ts";
import * as GitHubEvents from "../github/GitHubEvents.ts";
import { autoBudget, type ListedPull, QUIET_MS, reviewOf, whyNotReviewed } from "./autoReview.ts";
import { type CommitStatus, DAY_LIMIT, refusedStatus, settledStatus, skippedStatus } from "./pullStatus.ts";
import * as ReviewRuns from "./ReviewRuns.ts";
import * as Reviews from "./Reviews.ts";
import * as ReviewStatus from "./ReviewStatus.ts";
import * as ReviewStore from "./ReviewStore.ts";

// Reviews a pull request when it opens and on every push, without anyone pressing Review. Once a
// minute it reads the open pull requests on the repositories with reviews on and starts a review
// of each commit that autoReview.ts says wants one. When it started each is kept in
// `.server/review-auto.json`, so the day's limit holds across restarts. On a repository that posts
// with its status on, every head it doesn't start a review of gets the status pullStatus.ts says,
// so a branch rule requiring it is never left waiting. A pull request event from the linked relay
// runs the pass early, and once more when the push it announced has been quiet long enough to review.

const CHECK_EVERY = "1 minute";
// A burst of events, such as a push that opens a pull request, runs one pass once they've been quiet
// this long, and passes they start are at least EVENT_GAP apart, so events can't make the server
// read GitHub faster than that.
const EVENT_QUIET = "1 second";
const EVENT_GAP = "5 seconds";
// How long after a push has been quiet for QUIET_MS its repository's pass runs, so the pass is sure to find it quiet.
const AFTER_QUIET_MS = 1_000;
const StartsFile = Schema.Struct({ v: Schema.Literal(1), started: Schema.Array(Schema.String) });
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(StartsFile));

export class ReviewWatch extends Context.Service<
  ReviewWatch,
  {
    // One pass, which also runs every minute.
    readonly check: Effect.Effect<void>;
    // The reviews view, with whether the day's limit has paused the pass.
    readonly status: (may: Reviews.May) => Effect.Effect<ReviewsView, ReviewError>;
    // The view for a client that keeps it on screen: now, and again whenever it may have changed,
    // as a review is queued, starts or ends, a setting is saved, or a look reads GitHub, so every
    // client watching sees each as it lands. A change that leaves the view as it was pushes nothing.
    readonly changes: (may: Reviews.May) => Stream.Stream<ReviewsView, ReviewError>;
  }
>()("runnerbox/server/reviews/ReviewWatch") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const reviews = yield* Reviews.Reviews;
  const store = yield* ReviewStore.ReviewStore;
  const runs = yield* ReviewRuns.ReviewRuns;
  const statuses = yield* ReviewStatus.ReviewStatus;
  const github = yield* GitHub.GitHub;
  const events = yield* GitHubEvents.GitHubEvents;
  const path = join(serverDir, "review-auto.json");
  const checking = yield* Semaphore.make(1);

  // A file that's missing or unreadable counts as no starts: the limit then only holds from now.
  const started = fs.readFileString(path).pipe(
    Effect.map((text) => Option.match(decodeFile(text), { onNone: () => [], onSome: (file) => file.started })),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  const budget = Effect.gen(function* () {
    const { limits } = yield* reviews.settings;
    return autoBudget(yield* started, yield* Clock.currentTimeMillis, limits.autoPerDay);
  });

  // One pass. Returns, for each repository with a head still being pushed to, when the last of
  // them will have been quiet long enough to review.
  const pass = Effect.gen(function* () {
    const settling = new Map<string, number>();
    const { pulls, since, rules } = yield* reviews.open;
    const settings = yield* reviews.settings;
    const token = (yield* github.reach.pipe(Effect.orElseSucceed(() => null)))?.token ?? null;
    const on = (repo: string) => settings.repos.includes(repo) && settings.post.includes(repo) && settings.rules.status;
    const headOf = (pull: ListedPull) => ({ repo: pull.repo, number: pull.number, sha: pull.headSha, base: pull.base });
    const mark = (pull: ListedPull, status: CommitStatus | null, reviewed = false) => (status !== null && pull.headSha !== "" && on(pull.repo) ? statuses.claim(headOf(pull), status, reviewed) : Effect.void);
    // Every open pull request's kept reviews. One whose file can't be read is left for the next pass.
    const loaded = yield* Effect.forEach(pulls, (pull) => store.list(pull.repo, pull.number).pipe(Effect.option, Effect.map((kept) => [pull, kept] as const)));
    // A review of a head into a base speaks for every open pull request of that head into that base:
    // they merge the same code into the same branch.
    const reviewsOf = Map.groupBy(
      loaded.flatMap(([, kept]) => Option.getOrElse(kept, () => [])),
      (review) => JSON.stringify([review.repo, review.headSha, review.base]),
    );
    const consider = (pull: ListedPull, kept: ReadonlyArray<Review>) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        // A review sets its own status while it runs. Once it has ended, the pass says it too, so
        // one that a restart cut short, or that GitHub refused, is still settled. A reviewed head is
        // never reviewed again for another pull request, and its review outranks why it was skipped.
        const review = reviewOf(pull, [...kept, ...(reviewsOf.get(JSON.stringify([pull.repo, pull.headSha, pull.base])) ?? [])].toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)));
        if (review !== undefined) {
          if (!(yield* runs.running(pull.repo, pull.number))) yield* mark(pull, settledStatus(review), true);
          return;
        }
        const why = whyNotReviewed(pull, { since: since[pull.repo], reviews: kept, now, rules });
        if (why === "settling") settling.set(pull.repo, Math.max(settling.get(pull.repo) ?? 0, Date.parse(pull.updatedAt) + QUIET_MS));
        if (why !== null) return yield* mark(pull, skippedStatus(why));
        const { recent, room } = yield* budget;
        if (!room) return yield* mark(pull, DAY_LIMIT);
        // Counted only once it has started. One that couldn't, such as while an earlier commit's review
        // still runs or with Claude signed out, is tried again next pass and doesn't hold up the rest.
        const refused = yield* runs.start(pull.repo, pull.number).pipe(
          Effect.as(null),
          Effect.catch((error) => Effect.succeed(refusedStatus(error.reason))),
        );
        if (refused !== null) return yield* mark(pull, refused);
        yield* fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: 1, started: [...recent, new Date(now).toISOString()] })}\n`)));
      });
    // One pull request whose reviews can't be read is left for the next pass, not the rest with it.
    yield* Effect.forEach(loaded, ([pull, kept]) => (Option.isSome(kept) ? consider(pull, kept.value).pipe(Effect.ignore) : Effect.void), { discard: true });
    if (token !== null) yield* statuses.settle(token, pulls.filter((pull) => pull.headSha !== "").map(headOf), on);
    return settling;
  });
  // A pass that fails, with GitHub down or a file unreadable, is tried again in a minute.
  const passing = checking.withPermits(1)(pass.pipe(Effect.orElseSucceed((): ReadonlyMap<string, number> => new Map())));
  const check = Effect.asVoid(passing);

  // A repository GitHub refuses every status on is named where the view says what's wrong, unless
  // something else already is, such as GitHub not answering.
  const refusedOn = (repos: ReadonlyArray<string>) => (repos.length === 0 ? null : `GitHub refuses the RunnerBox review statuses on ${repos.join(", ")}, so they aren't set there until the server restarts, its GitHub sign-in changes, or the status is turned off and on. The GitHub App needs Commit statuses: Read and write.`);
  const status = (may: Reviews.May) =>
    Effect.all([reviews.status(may), budget, statuses.forbidden]).pipe(Effect.map(([view, { room }, forbidden]) => ({ ...view, autoPaused: !room, problem: view.problem ?? refusedOn(forbidden) })));

  // Each watcher also asks on its own, as often as the view's pull requests stay fresh, so its ask
  // reads GitHub once the last look has gone stale.
  const changes = (may: Reviews.May) =>
    // The store's count starts the watcher; the other's starting count would only start it again,
    // cutting short the first ask.
    Stream.merge(store.changed, reviews.changed.pipe(Stream.drop(1))).pipe(
      Stream.switchMap(() => Stream.fromEffectSchedule(status(may), Schedule.spaced(Reviews.PULLS_FRESH_MS))),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    );

  // A pull request event the relay forwards for a repository with reviews on runs the same pass
  // soon, rather than at the next minute. It's only a hint: the pass reads everything from GitHub
  // again, so an event that's wrong or never comes costs nothing but the wait.
  // A push is reviewed only once it has been quiet for a minute, so the pass an event runs usually
  // finds its head still settling. For each repository where it does, one more pass is set for when
  // that wait ends: one timer a repository, which a newer event for it cancels and the pass it runs
  // replaces, and which ends with the server.
  const scope = yield* Effect.scope;
  const timers = new Map<string, Fiber.Fiber<void>>();
  const cancel = (repo: string) =>
    Effect.suspend(() => {
      const timer = timers.get(repo);
      timers.delete(repo);
      return timer === undefined ? Effect.void : Fiber.interrupt(timer);
    });
  const later = (repo: string, at: number) =>
    Effect.gen(function* () {
      yield* cancel(repo);
      const wait = Math.max(0, at - (yield* Clock.currentTimeMillis)) + AFTER_QUIET_MS;
      const timer: Fiber.Fiber<void> = yield* Effect.sleep(`${wait} millis`).pipe(
        Effect.andThen(Effect.sync(() => (timers.get(repo) === timer ? void timers.delete(repo) : undefined))),
        Effect.andThen(check),
        Effect.forkIn(scope),
      );
      timers.set(repo, timer);
    });
  const reviewing = (event: GitHubEvent) =>
    event._tag !== "pullRequest"
      ? Effect.succeed(false)
      : reviews.settings.pipe(
          Effect.map((settings) => settings.repos.some((repo) => repo.toLowerCase() === event.repository.toLowerCase())),
          Effect.orElseSucceed(() => false),
        );
  const repoOf = (event: GitHubEvent) => (event._tag === "pullRequest" ? event.repository.toLowerCase() : "");
  yield* Effect.forkScoped(
    events.events.pipe(
      Stream.filterEffect(reviewing),
      Stream.tap((event) => cancel(repoOf(event))),
      Stream.debounce(EVENT_QUIET),
      Stream.runForEach(() =>
        passing.pipe(
          Effect.flatMap((settling) => Effect.forEach(settling, ([repo, at]) => later(repo.toLowerCase(), at), { discard: true })),
          Effect.andThen(Effect.sleep(EVENT_GAP)),
        ),
      ),
    ),
  );
  yield* Effect.forkScoped(check.pipe(Effect.repeat(Schedule.spaced(CHECK_EVERY))));
  return ReviewWatch.of({ check, status, changes });
});

export const layer = Layer.effect(ReviewWatch, make);
