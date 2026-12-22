import { join } from "node:path";
import type { GitHubEvent, Review, ReviewError, ReviewsView } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
import { type MergedPull, owedOf } from "./owedReviews.ts";
import { type CommitStatus, dayLimit, OWED, OWED_ENDED, refusedStatus, settledStatus, skippedStatus } from "./pullStatus.ts";
import { runEventPasses } from "../github/eventPasses.ts";
import * as ReviewRuns from "./ReviewRuns.ts";
import * as Reviews from "./Reviews.ts";
import * as ReviewStatus from "./ReviewStatus.ts";
import * as ReviewStore from "./ReviewStore.ts";

// Reviews a pull request when it opens and on every push, without anyone pressing Review. Once a
// minute it reads the open pull requests on the repositories with reviews on and starts a review
// of each commit that autoReview.ts says wants one. When it started each is kept in
// `.server/review-auto.json`, so the day's limit holds across restarts. Room the open pull requests
// leave under that limit goes to the oldest pull request that merged before its review
// (owedReviews.ts), one at a time. On a repository that posts with its status on, every head it
// doesn't start a review of gets the status pullStatus.ts says, so a branch rule requiring it is
// never left waiting. A pull request event from the linked relay runs the pass early, and once more
// when the push it announced has been quiet long enough to review (github/eventPasses.ts). A review
// whose comment waits for a bot pass is posted here once one can be had, a merged pull request's
// included.

const CHECK_EVERY = "1 minute";
// An owed review GitHub or the pull request refused to start is set aside this long, so the next
// owed one goes ahead of it. One refused for a reason every pull request shares, such as Claude
// Code not being ready, isn't set aside: the next would be refused the same way.
const SET_ASIDE_MS = 3_600_000;
const SET_ASIDE_FOR: ReadonlyArray<ReviewError["reason"]> = ["pull_not_found", "pull_closed", "review_running", "github_unreachable"];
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
    return { ...autoBudget(yield* started, yield* Clock.currentTimeMillis, limits.autoPerDay), perDay: limits.autoPerDay };
  });
  // Every review the pass starts, open or merged, is counted alike.
  const count = (recent: ReadonlyArray<string>, now: number) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: 1, started: [...recent, new Date(now).toISOString()] })}\n`)));
  // Owed reviews set aside after a refused start, by pull request, until when. Only in memory: a
  // restart tries each again once.
  const setAside = new Map<string, number>();

  // One pass. Returns the soonest moment a head still being pushed to will have been quiet long
  // enough to review, or null when none is.
  const pass = Effect.gen(function* () {
    let soonest: number | null = null;
    const { pulls, whole, merged, mergedWhole, since, rules } = yield* reviews.open;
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
    // The heads and bases this pass started a review of.
    const startedNow = new Set<string>();
    const consider = (pull: ListedPull, kept: ReadonlyArray<Review>) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        // A review sets its own status while it runs. Once it has ended, the pass says it too, so
        // one that a restart cut short, or that GitHub refused, is still settled. A reviewed head is
        // never reviewed again for another pull request, and its review outranks why it was skipped.
        const review = reviewOf(pull, [...kept, ...(reviewsOf.get(JSON.stringify([pull.repo, pull.headSha, pull.base])) ?? [])].toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)));
        if (review !== undefined) {
          if (yield* runs.running(pull.repo, pull.number)) return;
          // A comment that waited for a bot pass is posted first, so the status links to it.
          const reposted = yield* runs.repost(pull.repo, pull.number);
          yield* mark(pull, settledStatus(reposted?.id === review.id ? reposted : review), true);
          return;
        }
        const why = whyNotReviewed(pull, { since: since[pull.repo], reviews: kept, now, rules });
        if (why === "settling") soonest = Math.min(soonest ?? Number.POSITIVE_INFINITY, Date.parse(pull.updatedAt) + QUIET_MS);
        if (why !== null) return yield* mark(pull, skippedStatus(why));
        const { recent, room, perDay } = yield* budget;
        if (!room) return yield* mark(pull, dayLimit(perDay));
        // Counted only once it has started. One that couldn't, such as while an earlier commit's review
        // still runs, or with Claude signed out, is tried again next pass, and doesn't hold up the
        // rest. One that merged after it was listed isn't started as open: it's owed, and waits its
        // turn behind those that merged before it.
        const refused = yield* runs.start(pull.repo, pull.number, { merged: false }).pipe(
          Effect.as(null),
          Effect.catch((error) => Effect.succeed({ status: refusedStatus(error.reason) })),
        );
        if (refused !== null) return yield* mark(pull, refused.status);
        startedNow.add(JSON.stringify([pull.repo, pull.headSha, pull.base]));
        yield* count(recent, now);
      });
    // The merged ones, weighed before the open ones are started, so the time this takes never sits
    // between a review the pass starts and the settle that follows. No open pull request's start can
    // be of one of these: GitHub says it merged, and the open ones are started only while open. A
    // merged head whose reviews can't all be read is held as it is: it's kept from being settled as
    // gone, and isn't started. So is every one when no review can be read, and its repository's
    // merges then don't count as read.
    const everyReview = yield* store.all.pipe(Effect.option);
    const byHead = Map.groupBy(Option.getOrElse(everyReview, (): ReadonlyArray<Review> => []), (review) => JSON.stringify([review.repo, review.headSha, review.base]));
    const owed: MergedPull[] = [];
    const held: MergedPull[] = [];
    const now = yield* Clock.currentTimeMillis;
    for (const pull of Option.isSome(everyReview) ? merged.toSorted((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt)) : []) {
      if (pull.headSha === "") continue;
      const elsewhere = (byHead.get(JSON.stringify([pull.repo, pull.headSha, pull.base])) ?? []).toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
      const review = reviewOf(pull, elsewhere);
      if (review !== undefined) {
        // One running sets its own word. One after the merge is settled by the pass once it has
        // ended, as an open one's is, so one a restart cut short isn't left pending. One from while
        // it was open set its own then, and the head is left to be settled as an open one's that went.
        const running = yield* runs.running(review.repo, review.number);
        if (running || review.merged === true) held.push(pull);
        if (!running && review.merged === true) yield* mark(pull, settledStatus(review), true);
        continue;
      }
      const own = yield* store.list(pull.repo, pull.number).pipe(Effect.option);
      if (Option.isNone(own)) {
        held.push(pull);
        continue;
      }
      const owes = owedOf(pull, { since: since[pull.repo], reviews: own.value, elsewhere, now, rules });
      if (owes === null) continue;
      held.push(pull);
      yield* mark(pull, owes === "owed" ? OWED : OWED_ENDED);
      if (owes === "owed") owed.push(pull);
    }
    // One pull request whose reviews can't be read is left for the next pass, not the rest with it.
    yield* Effect.forEach(loaded, ([pull, kept]) => (Option.isSome(kept) ? consider(pull, kept.value).pipe(Effect.ignore) : Effect.void), { discard: true });

    // Room the open ones left goes to the oldest owed, one at a time and only into an empty queue,
    // so an open pull request that comes up next waits behind one review at most. Counted like any
    // the pass starts. A limit or count that can't be read or written doesn't keep the statuses
    // from being settled. One whose head and base an open pull request's review just took owes none.
    for (const [key, until] of setAside) if (until <= now) setAside.delete(key);
    const next = owed.find((pull) => !setAside.has(`${pull.repo}#${pull.number}`) && !startedNow.has(JSON.stringify([pull.repo, pull.headSha, pull.base])));
    if (next !== undefined && !(yield* runs.busy)) {
      yield* Effect.gen(function* () {
        const { recent, room } = yield* budget;
        if (!room) return;
        const refused = yield* runs.start(next.repo, next.number, { merged: true }).pipe(
          Effect.as(null),
          Effect.catch((error) => Effect.succeed(error.reason)),
        );
        if (refused === null) return yield* count(recent, now);
        if (SET_ASIDE_FOR.includes(refused)) setAside.set(`${next.repo}#${next.number}`, now + SET_ASIDE_MS);
        yield* mark(next, refusedStatus(refused));
      }).pipe(Effect.ignore);
    }
    // Open heads first, so their words go out before a backlog of merged ones'.
    const seen = [...pulls, ...held].filter((pull) => pull.headSha !== "").map(headOf);
    if (token !== null) yield* statuses.settle(token, seen, on, Option.isSome(everyReview) ? whole.filter((repo) => mergedWhole.includes(repo)) : []);
    // A review after merging, pressed or owed, whose comment waits for a bot pass, is posted here
    // too, since no open list has it. It's found in the kept reviews, whenever it merged; one whose
    // comment waits is read from GitHub to post it, and nothing here starts a review. After the
    // statuses are settled, so the time this takes never sits between a review the pass just
    // started and that settle.
    const listed = new Set(pulls.map((pull) => `${pull.repo}#${pull.number}`));
    const afterMerge = Option.getOrElse(everyReview, (): ReadonlyArray<Review> => []).filter((review) => review.merged === true && review.commentWaits === true && !listed.has(`${review.repo}#${review.number}`));
    yield* Effect.forEach(new Map(afterMerge.map((review) => [`${review.repo}#${review.number}`, review])).values(), (review) => runs.repost(review.repo, review.number), { discard: true });
    return soonest;
  });
  // A pass that fails, with GitHub down or a file unreadable, is tried again in a minute.
  const passing = checking.withPermits(1)(pass.pipe(Effect.orElseSucceed(() => null)));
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
  const reviewing = (event: GitHubEvent) =>
    event._tag !== "pullRequest"
      ? Effect.succeed(false)
      : reviews.settings.pipe(
          Effect.map((settings) => settings.repos.some((repo) => repo.toLowerCase() === event.repository.toLowerCase())),
          Effect.orElseSucceed(() => false),
        );
  yield* Effect.forkScoped(runEventPasses(events.events.pipe(Stream.filterEffect(reviewing)), passing));
  yield* Effect.forkScoped(check.pipe(Effect.repeat(Schedule.spaced(CHECK_EVERY))));
  return ReviewWatch.of({ check, status, changes });
});

export const layer = Layer.effect(ReviewWatch, make);
