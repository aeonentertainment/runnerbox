import { join } from "node:path";
import { type GitHubEvent, REVIEW_AUTO_PER_DAY, type Review, ReviewError, type ReviewsView } from "@runnerbox/contracts";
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
import { autoBudget, type ListedPull, QUIET_MS, rerunOf, reviewOf, whyNotReviewed } from "./autoReview.ts";
import { type MergedPull, owedOf, owedRoom } from "./owedReviews.ts";
import { pausedSaid } from "./accountPause.ts";
import { ACCOUNT_PAUSED, type CommitStatus, dayLimit, LOCAL_SETS_NONE, OWED, OWED_ENDED, QUEUED, REVIEWING, refusedStatus, settledStatus, skippedStatus } from "./pullStatus.ts";
import { runEventPasses } from "../github/eventPasses.ts";
import * as ReviewPause from "./ReviewPause.ts";
import * as ReviewAnswers from "./ReviewAnswers.ts";
import * as ReviewReplies from "./ReviewReplies.ts";
import * as ReviewRuns from "./ReviewRuns.ts";
import * as Reviews from "./Reviews.ts";
import * as ReviewStatus from "./ReviewStatus.ts";
import * as ReviewStore from "./ReviewStore.ts";

// Reviews a pull request when it opens and on every push, without anyone pressing Review. Once a
// minute it reads the open pull requests on the repositories with reviews on and starts a review
// of each commit that autoReview.ts says wants one. When it started each is kept in
// `.server/review-auto.json`, so the day's limit holds across restarts. Pull requests that merged
// before their review (owedReviews.ts) get at most half that limit, rounded down. On a repository
// that posts with its status on, every head it doesn't start a review of gets the status
// pullStatus.ts says, so a branch rule requiring it is never left waiting. A pull request event from
// the linked relay runs the pass early, and once more when the push it announced has been quiet long
// enough to review (github/eventPasses.ts). A review whose comment waits for a bot pass is posted
// here once one can be had, a merged pull request's included. While the Claude account reviews run on
// can't be used, the pass starts one review when a try is due (accountPause.ts), an open pull
// request's before an owed one, and says why on every head it would have reviewed.
// Each pass ends by reading what people said back on GitHub (ReviewReplies.ts), which may start a
// review someone with write access asked for, counted like the pass's own: on repositories with an
// open pull request, and not while reviews wait for the account or post nothing.

const CHECK_EVERY = "1 minute";
// An owed review refused for its own pull request is set aside this long, so the next goes ahead;
// one refused for a reason they all share, such as Claude Code not ready, isn't.
const SET_ASIDE_MS = 3_600_000;
const SET_ASIDE_FOR: ReadonlyArray<ReviewError["reason"]> = ["pull_not_found", "pull_closed", "review_running", "github_unreachable"];
// Why an asked-for review can never start, rather than not yet.
const NOT_REVIEWABLE: ReadonlyArray<ReviewError["reason"]> = ["pull_not_found", "pull_closed", "reviews_off", "unknown_repo"];
const ASK_AGAIN: ReviewReplies.Asked = { kind: "wait" };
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
    // Makes `accountId` the account reviews run on, and returns the view.
    readonly setAccount: (accountId: string, may: Reviews.May) => Effect.Effect<ReviewsView, ReviewError>;
    // Turns posting to GitHub on or off for reviews on the chosen local model, and returns the view.
    readonly setLocalPosting: (post: boolean, may: Reviews.May) => Effect.Effect<ReviewsView, ReviewError>;
    // Picks the model reviews run on, under the same lock as the account, and returns the whole view.
    readonly setModel: (model: string, may: Reviews.May) => Effect.Effect<ReviewsView, ReviewError>;
  }
>()("runnerbox/server/reviews/ReviewWatch") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const reviews = yield* Reviews.Reviews;
  const store = yield* ReviewStore.ReviewStore;
  const runs = yield* ReviewRuns.ReviewRuns;
  const pauses = yield* ReviewPause.ReviewPause;
  const statuses = yield* ReviewStatus.ReviewStatus;
  const github = yield* GitHub.GitHub;
  const events = yield* GitHubEvents.GitHubEvents;
  const replies = yield* ReviewReplies.ReviewReplies;
  const answers = yield* ReviewAnswers.ReviewAnswers;
  const path = join(serverDir, "review-auto.json");
  const checking = yield* Semaphore.make(1);

  // A file that's missing or unreadable counts as no starts: the limit then only holds from now.
  const started = fs.readFileString(path).pipe(
    Effect.map((text) => Option.match(decodeFile(text), { onNone: () => [], onSome: (file) => file.started })),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  // A start that turned out not to be a review, as the account couldn't run it, isn't counted, and
  // leaves the file at the next count. With the owner's limit off there's always room, and starts
  // are still counted, so turning it on again counts the last 24 hours.
  const budget = Effect.gen(function* () {
    const { limits } = yield* reviews.settings;
    const uncounted = yield* runs.uncounted;
    const counted = autoBudget((yield* started).filter((at) => !uncounted.has(at)), yield* Clock.currentTimeMillis, limits.autoPerDay);
    const unlimited = limits.noDailyLimit === true;
    return { ...counted, room: unlimited || counted.room, unlimited, perDay: limits.autoPerDay };
  });
  // Every review the pass starts, open or merged, is counted alike, by when it started, before it's
  // recorded, so a crash between the two never leaves a review uncounted. A rerun of one a restart
  // cut short was counted when it first started, so it's given only for that head and base.
  const counting = yield* Semaphore.make(1);
  const writeStarts = (started: ReadonlyArray<string>) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: 1, started })}\n`)),
      Effect.mapError(() => new ReviewError({ reason: "unreadable" })),
    );
  // Read again under the lock, so a start dropped since the pass weighed its room isn't written back.
  const countAt = (at: string) =>
    counting.withPermits(1)(
      Effect.gen(function* () {
        const uncounted = yield* runs.uncounted;
        const { recent } = autoBudget((yield* started).filter((at) => !uncounted.has(at)), yield* Clock.currentTimeMillis, REVIEW_AUTO_PER_DAY.maximum);
        yield* writeStarts([...recent, at]);
      }),
    );
  const count = (review: Review) => countAt(review.startedAt);
  // A start that wasn't a review leaves the file at once, not at the next count, so a restart, which
  // forgets which they were, doesn't count them again. A long queue dropped at a usage limit is many.
  const forgetUncounted = counting.withPermits(1)(
    Effect.gen(function* () {
      const uncounted = yield* runs.uncounted;
      const all = yield* started;
      const kept = all.filter((at) => !uncounted.has(at));
      if (kept.length < all.length) yield* writeStarts(kept);
    }),
  ).pipe(Effect.ignore);
  // A local model costs nothing, so its reviews aren't counted toward the day's limit.
  const paidFor = (pull: ListedPull, rerun: boolean, local: boolean) => (rerun ? { rerunOf: { headSha: pull.headSha, base: pull.base } } : local ? {} : { charge: count });
  // Whether reviews run on a local model, and whether the owner turned posting on for it.
  const onLocal = runs.account.pipe(
    Effect.map(({ chosen, localPosting }) => ({ local: chosen?.driver === "local", posts: localPosting === true })),
    Effect.orElseSucceed(() => ({ local: false, posts: false })),
  );
  // A review someone with write access asked for in a comment (ReviewReplies.ts): counted toward
  // the day's limit like the pass's own, and not started without room, nor while reviews wait for
  // the account, so it never takes the pass's try. What it came to says whether to ask again.
  const startAsked = (repo: string, number: number) =>
    Effect.gen(function* () {
      if ((yield* runs.paused) !== null) return ASK_AGAIN;
      const { local } = yield* onLocal;
      if (!local && !(yield* budget).room) return { kind: "used" } satisfies ReviewReplies.Asked;
      return yield* runs.start(repo, number, { merged: false, auto: true, ...(local ? {} : { charge: count }) }).pipe(
        Effect.map((review): ReviewReplies.Asked => ({ kind: "started", at: review.startedAt })),
        Effect.catch((error) => Effect.succeed<ReviewReplies.Asked>(NOT_REVIEWABLE.includes(error.reason) ? { kind: "gone" } : ASK_AGAIN)),
      );
    }).pipe(Effect.orElseSucceed(() => ASK_AGAIN));
  // An answer's turn (ReviewAnswers.ts) isn't taken without room under the day's limit, and once it
  // has run is counted toward it like a review. None on a local model.
  const answerRoom = Effect.gen(function* () {
    return !(yield* onLocal).local && (yield* budget).room;
  }).pipe(Effect.orElseSucceed(() => false));
  const countAnswer = Clock.currentTimeMillis.pipe(Effect.flatMap((now) => countAt(new Date(now).toISOString())), Effect.ignore);

  // Owed reviews set aside, by pull request, until when. In memory, so a restart tries each again.
  const setAside = new Map<string, number>();

  // One pass. Returns the soonest moment a head still being pushed to will have been quiet long
  // enough to review, or null when none is.
  const pass = Effect.gen(function* () {
    let soonest: number | null = null;
    const { pulls, whole, merged, mergedWhole, since, rules } = yield* reviews.open;
    const settings = yield* reviews.settings;
    // While reviews wait for the account, at most one starts a pass, and only once a try is due and no
    // review is queued or running, which may be the last try.
    const pause = yield* runs.paused;
    const queued = pause !== null && (yield* runs.busy);
    let tried = false;
    let refused = false;
    const waiting = () => pause !== null && (!pause.due || tried || queued);
    const token = (yield* github.reach.pipe(Effect.orElseSucceed(() => null)))?.token ?? null;
    // A local model's reviews set no status, nor does the pass while reviews run on one, until the
    // owner turns posting on for it. Its word is then its findings, never a pass.
    const { local, posts } = yield* onLocal;
    const quiet = local && !posts;
    const on = (repo: string) => !quiet && settings.repos.includes(repo) && settings.post.includes(repo) && settings.rules.status;
    const wordOf = (review: Review, merged?: boolean) => (review.local === undefined || posts ? settledStatus(review, merged) : null);
    const headOf = (pull: ListedPull, merged = false) => ({ repo: pull.repo, number: pull.number, sha: pull.headSha, base: pull.base, merged });
    // `merged` for a merged pull request, whose word never shows over an open one's.
    const mark = (pull: ListedPull, status: CommitStatus | null, { reviewed = false, merged = false } = {}) => (status !== null && pull.headSha !== "" && on(pull.repo) ? statuses.claim(headOf(pull, merged), status, reviewed) : Effect.void);
    // Every open pull request's kept reviews. One whose file can't be read is left for the next pass.
    const loaded = yield* Effect.forEach(pulls, (pull) => store.list(pull.repo, pull.number).pipe(Effect.option, Effect.map((kept) => [pull, kept] as const)));
    // Every kept review, of open, merged and closed pull requests alike. A review of a head into a
    // base speaks for every pull request of that head into that base, whether or not the one it ran
    // on is still open: they merge the same code into the same branch. While they can't be read, no
    // pull request is started, settled or given a word.
    const everyReview = yield* store.all.pipe(Effect.option);
    const byHead = Map.groupBy(Option.getOrElse(everyReview, (): ReadonlyArray<Review> => []), (review) => JSON.stringify([review.repo, review.headSha, review.base]));
    const reviewsOf = (pull: ListedPull) => byHead.get(JSON.stringify([pull.repo, pull.headSha, pull.base])) ?? [];
    // The heads and bases this pass started a review of.
    const startedNow = new Set<string>();
    const consider = (pull: ListedPull, kept: ReadonlyArray<Review>) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        // A review sets its own status while it runs. Once it has ended, the pass says it too, so
        // one that a restart cut short, or that GitHub refused, is still settled. A reviewed head is
        // never reviewed again for another pull request, and its review outranks why it was skipped.
        // An open pull request says it in the open words, whatever pull request it ran on.
        const known = [...kept, ...reviewsOf(pull)].toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
        const review = reviewOf(pull, known);
        if (review !== undefined) {
          if (yield* runs.running(pull.repo, pull.number)) return;
          // Another pull request's review still going sets its own words, unless they're after
          // merging, which aren't true for this one: then it says it's being reviewed.
          if (review.number !== pull.number && review.merged === true && (review.state === "queued" || review.state === "running")) {
            return yield* mark(pull, review.state === "queued" ? QUEUED : REVIEWING, { reviewed: true });
          }
          // A comment that waited for a bot pass is posted first, so the status links to it.
          const reposted = yield* runs.repost(pull.repo, pull.number);
          yield* mark(pull, wordOf(reposted?.id === review.id ? reposted : review, false), { reviewed: true });
          return;
        }
        const why = whyNotReviewed(pull, { since: since[pull.repo], reviews: kept, now, rules });
        if (why === "settling") soonest = Math.min(soonest ?? Number.POSITIVE_INFINITY, Date.parse(pull.updatedAt) + QUIET_MS);
        if (why !== null) return yield* mark(pull, skippedStatus(why));
        // Another pull request of this head into this base started a review this pass, which speaks for both.
        if (startedNow.has(JSON.stringify([pull.repo, pull.headSha, pull.base]))) return;
        if (waiting()) return yield* mark(pull, ACCOUNT_PAUSED);
        const rerun = rerunOf(pull, known) !== undefined;
        const { room, perDay } = yield* budget;
        if (!room && !rerun && !local) return yield* mark(pull, dayLimit(perDay));
        // Counted only once it has started. One that couldn't, such as while an earlier commit's review
        // still runs, or with Claude signed out, is tried again next pass, and doesn't hold up the
        // rest. One that merged after it was listed isn't started as open: it's owed, and waits its
        // turn behind those that merged before it.
        const started = yield* runs.start(pull.repo, pull.number, { merged: false, auto: true, ...paidFor(pull, rerun, local) }).pipe(
          Effect.catch((error) => Effect.succeed({ status: refusedStatus(error.reason) })),
        );
        if ("status" in started) {
          refused = true;
          return yield* mark(pull, started.status);
        }
        tried = true;
        startedNow.add(JSON.stringify([pull.repo, pull.headSha, pull.base]));
      });
    // Merged ones are weighed before open ones start, so this never sits between a start and the
    // settle. One whose reviews can't be read is held as it is, neither started nor settled as gone.
    const owed: MergedPull[] = [];
    const held: MergedPull[] = [];
    const now = yield* Clock.currentTimeMillis;
    for (const pull of Option.isSome(everyReview) ? merged.toSorted((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt)) : []) {
      if (pull.headSha === "") continue;
      const elsewhere = reviewsOf(pull).toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
      const review = reviewOf(pull, elsewhere);
      if (review !== undefined) {
        // Settled by the pass once it ends, as an open one's is: also one that started while the pull
        // request was open, which nothing else settles once the server was killed in the middle of it.
        held.push(pull);
        if (!(yield* runs.running(review.repo, review.number))) yield* mark(pull, wordOf(review), { reviewed: true, merged: true });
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
      yield* mark(pull, owes === "ended" ? OWED_ENDED : pause === null ? OWED : ACCOUNT_PAUSED, { merged: true });
      if (owes === "owed") owed.push(pull);
    }
    // One pull request whose reviews can't be read is left for the next pass, not the rest with it.
    if (Option.isSome(everyReview)) yield* Effect.forEach(loaded, ([pull, kept]) => (Option.isSome(kept) ? consider(pull, kept.value).pipe(Effect.ignore) : Effect.void), { discard: true });

    // The oldest owed with room under the day's limit, if there is one, or a rerun, which needs none, starts only into
    // an empty queue, with no open push waiting out its minute, so an open pull request that comes
    // up waits behind at most that one. `startedNow` covers a review of the same head and base that
    // ended before `busy` was asked.
    for (const [key, until] of setAside) if (until <= now) setAside.delete(key);
    if (owed.length > 0 && soonest === null && !waiting() && !(yield* runs.busy)) {
      yield* Effect.gen(function* () {
        // Without a limit owed ones take no share of it: they still start only into an empty queue.
        const { recent, perDay, unlimited } = yield* budget;
        const room = unlimited || owedRoom(recent.length, perDay);
        const rerun = (pull: MergedPull) => rerunOf(pull, reviewsOf(pull)) !== undefined;
        const next = owed.find((pull) => !setAside.has(`${pull.repo}#${pull.number}`) && !startedNow.has(JSON.stringify([pull.repo, pull.headSha, pull.base])) && (room || rerun(pull) || local));
        if (next === undefined) return;
        const started = yield* runs.start(next.repo, next.number, { merged: true, auto: true, ...paidFor(next, rerun(next), local) }).pipe(Effect.catch((error) => Effect.succeed(error.reason)));
        if (typeof started !== "string") {
          tried = true;
          return;
        }
        refused = true;
        if (SET_ASIDE_FOR.includes(started)) setAside.set(`${next.repo}#${next.number}`, now + SET_ASIDE_MS);
        yield* mark(next, refusedStatus(started), { merged: true });
      }).pipe(Effect.ignore);
    }
    // A try that came due with nothing to try lifts the pause, so its notice doesn't outlast the
    // problem; the next review that can't run pauses them again. Only when that's known: every list
    // read whole, no push waiting out its minute, no start refused and no review queued or running.
    const readWhole = Option.isSome(everyReview) && settings.repos.every((repo) => whole.includes(repo) && mergedWhole.includes(repo));
    if (pause?.due === true && !tried && !refused && !queued && soonest === null && readWhole) yield* pauses.lift(pause.held);
    // A repository counts as read whole only when its merges and the kept reviews were too.
    const heads = (list: ReadonlyArray<ListedPull>) => list.filter((pull) => pull.headSha !== "").map((pull) => headOf(pull));
    if (token !== null) yield* statuses.settle(token, heads(pulls), heads(held), on, Option.isSome(everyReview) ? whole.filter((repo) => mergedWhole.includes(repo)) : [], quiet ? LOCAL_SETS_NONE : undefined);
    // A review after merging whose comment waits for a bot pass is posted here, found among the kept
    // reviews; after the settle, so this never sits between a start and it.
    const listed = new Set(pulls.map((pull) => `${pull.repo}#${pull.number}`));
    const afterMerge = Option.getOrElse(everyReview, (): ReadonlyArray<Review> => []).filter((review) => review.merged === true && review.commentWaits === true && !listed.has(`${review.repo}#${review.number}`));
    yield* Effect.forEach(new Map(afterMerge.map((review) => [`${review.repo}#${review.number}`, review])).values(), (review) => runs.repost(review.repo, review.number), { discard: true });
    // Then what people said back, on the repositories that post and have an open pull request, the
    // only kind a command works on. Not while reviews wait for the account, so a command waits too,
    // and not while they post nothing, where whoever asked would see nothing.
    const posting = settings.repos.filter((repo) => settings.post.includes(repo));
    const asking: ReviewReplies.Asking = {
      posting,
      reading: posting.filter((repo) => pulls.some((pull) => pull.repo === repo)),
      open: new Set(pulls.map((pull) => `${pull.repo}#${pull.number}`)),
      whole: new Set(whole),
      dropped: yield* runs.uncounted,
      answered: new Map(
        pulls.flatMap((pull) => {
          const finished = reviewsOf(pull).flatMap((review) => (review.state === "done" && review.finishedAt !== null ? [Date.parse(review.finishedAt)] : []));
          return finished.length === 0 ? [] : [[`${pull.repo}#${pull.number}`, Math.max(...finished)] as const];
        }),
      ),
    };
    // On a local model with posting on, commands still start its reviews, uncounted; replies get no answers.
    if (token !== null && pause === null && !quiet) yield* replies.poll(token, asking, startAsked, (reply, own) => (local ? Effect.succeed("none" as const) : answers.answer(token, reply, { room: answerRoom, count: countAnswer, ...own })));
    return soonest;
  });
  // A pass that fails, with GitHub down or a file unreadable, is tried again in a minute.
  const passing = checking.withPermits(1)(pass.pipe(Effect.orElseSucceed(() => null)));
  const check = Effect.asVoid(passing);

  // A repository GitHub refuses every status on is named where the view says what's wrong, unless
  // something else already is, such as GitHub not answering.
  const refusedOn = (repos: ReadonlyArray<string>) => (repos.length === 0 ? null : `GitHub refuses the RunnerBox review statuses on ${repos.join(", ")}, so they aren't set there until the server restarts, its GitHub sign-in changes, or the status is turned off and on. The GitHub App needs Commit statuses: Read and write.`);
  const status = (may: Reviews.May) =>
    Effect.all([reviews.status(may), budget, statuses.forbidden, runs.paused, runs.account]).pipe(
      Effect.map(([view, { room }, forbidden, pause, { chosen, choices, localPosting }]) => {
        const paused = pause === null ? null : pausedSaid(pause.problem);
        return { ...view, autoPaused: !room && chosen?.driver !== "local", problem: view.problem ?? paused ?? refusedOn(forbidden), ...(paused === null ? {} : { paused }), account: chosen, accounts: choices, ...(localPosting === undefined ? {} : { localPosting }) };
      }),
    );
  const setAccount = (accountId: string, may: Reviews.May) => runs.chooseAccount(accountId).pipe(Effect.andThen(status(may)));
  const setLocalPosting = (post: boolean, may: Reviews.May) => runs.setLocalPosting(post).pipe(Effect.andThen(status(may)));
  const setModel = (model: string, may: Reviews.May) => runs.choosing(reviews.setModel(model, may)).pipe(Effect.andThen(status(may)));

  // Each watcher also asks on its own, as often as the view's pull requests stay fresh, so its ask
  // reads GitHub once the last look has gone stale.
  const changes = (may: Reviews.May) =>
    // The store's count starts the watcher; the other's starting count would only start it again,
    // cutting short the first ask.
    Stream.mergeAll([store.changed, reviews.changed.pipe(Stream.drop(1)), runs.accountChanged.pipe(Stream.drop(1))], { concurrency: "unbounded" }).pipe(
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
  yield* Effect.forkScoped(Stream.runForEach(runs.uncountedChanged.pipe(Stream.drop(1)), () => forgetUncounted));
  return ReviewWatch.of({ check, status, changes, setAccount, setModel, setLocalPosting });
});

export const layer = Layer.effect(ReviewWatch, make);
