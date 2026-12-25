import { join, sep } from "node:path";
import { Review, ReviewError } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { repoDirectory } from "./repoDirectory.ts";

// Each pull request's reviews, in `.server/reviews/<owner>/<name>/<number>.json`, owner-only, the
// newest first. A review is written when it starts and again as it ends.

const PullFile = Schema.Struct({ v: Schema.Literal(1), reviews: Schema.Array(Review) });
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(PullFile));
// Older reviews of a pull request are dropped past this many, all but its newest finished one,
// which holds the findings still open on it, so reviews that fail or stop can't push them out.
const KEPT_PER_PULL = 20;
const pruned = (reviews: ReadonlyArray<Review>) => {
  const newest = reviews.slice(0, KEPT_PER_PULL);
  const finished = reviews.find((review) => review.state === "done");
  return finished === undefined || newest.includes(finished) ? newest : [...newest.slice(0, KEPT_PER_PULL - 1), finished];
};

const CUT_SHORT = "The server stopped while this review was running.";
// A review a restart cut short, as a read settles it.
export const cutShort = (review: Review) => review.state === "failed" && review.problem === CUT_SHORT;

export class ReviewStore extends Context.Service<
  ReviewStore,
  {
    readonly list: (repo: string, number: number) => Effect.Effect<ReadonlyArray<Review>, ReviewError>;
    // Every review kept, of every pull request, for totals across them. A pull request whose file
    // won't decode is left out, so one bad file doesn't take the totals down; reading it says why.
    readonly all: Effect.Effect<ReadonlyArray<Review>, ReviewError>;
    // Adds the review, or replaces the one with its ID.
    readonly put: (review: Review) => Effect.Effect<void, ReviewError>;
    // Drops the review with this one's ID, as one that wasn't one: the account it ran on couldn't be used.
    readonly remove: (review: Review) => Effect.Effect<void, ReviewError>;
    // Marks a review as one a fiber in this process is working on, until the effect it wraps ends.
    // Marks may overlap: it counts as worked on until the last one ends.
    readonly live: <A, E, R>(id: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    // Counts up after each put, as a review is queued, starts, ends or stops, now and as it changes.
    readonly changed: Stream.Stream<number>;
  }
>()("runnerbox/server/reviews/ReviewStore") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const unreadable = () => new ReviewError({ reason: "unreadable" });
  const lock = yield* Semaphore.make(1);
  // How many marks each review being worked on here holds.
  const working = new Map<string, number>();
  const puts = yield* SubscriptionRef.make(0);
  const dirOf = (repo: string) => repoDirectory(join(serverDir, "reviews"), repo);

  // A review still marked as going that no fiber here was working on was cut short by a restart.
  // `worked` is who was working before the file was read: a review ends by writing its last state,
  // then leaves `working`, so one read as still going while it was working is only a stale read,
  // never a review the server lost.
  const settled = (review: Review, worked: ReadonlySet<string>): Review =>
    (review.state === "queued" || review.state === "running") && !worked.has(review.id)
      ? { ...review, state: "failed", finishedAt: review.finishedAt ?? review.startedAt, problem: CUT_SHORT }
      : review;

  const read = (repo: string, number: number) =>
    dirOf(repo).pipe(
      Effect.flatMap((dir) =>
        fs.readFileString(join(dir, `${number}.json`)).pipe(
          Effect.map(Option.some),
          Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
          Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value).pipe(Effect.map((file) => file.reviews)) : Effect.succeed<ReadonlyArray<Review>>([]))),
          Effect.mapError(unreadable),
        ),
      ),
    );

  const list = (repo: string, number: number) =>
    Effect.suspend(() => {
      const worked = new Set(working.keys());
      return read(repo, number).pipe(Effect.map((reviews) => reviews.map((review) => settled(review, worked))));
    });

  // A pull request's file as `read` names it, relative to the reviews directory. Anything else there is skipped.
  const pullOf = (path: string) => {
    const [owner, name, file, ...rest] = path.split(sep);
    const number = file?.match(/^(\d+)\.json$/)?.[1];
    return owner && name && number && rest.length === 0 ? [{ repo: `${owner}/${name}`, number: Number(number) }] : [];
  };
  const all = fs.readDirectory(join(serverDir, "reviews"), { recursive: true }).pipe(
    Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed<Array<string>>([]) : Effect.fail(error))),
    Effect.mapError(unreadable),
    Effect.map((paths) => paths.flatMap(pullOf)),
    Effect.flatMap((pulls) => Effect.forEach(pulls, ({ repo, number }) => list(repo, number).pipe(Effect.orElseSucceed((): ReadonlyArray<Review> => [])))),
    Effect.map((lists) => lists.flat()),
  );

  // Writes the pull request's reviews as `change` leaves the others, those without `review`'s ID.
  const write = (review: Review, change: (others: ReadonlyArray<Review>) => ReadonlyArray<Review>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const others = (yield* read(review.repo, review.number)).filter((each) => each.id !== review.id);
        const reviews = change(others);
        const dir = yield* dirOf(review.repo);
        yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
          Effect.andThen(writeFileAtomic(fs, join(dir, `${review.number}.json`), `${JSON.stringify({ v: 1, reviews })}\n`)),
          Effect.mapError(unreadable),
        );
        yield* SubscriptionRef.update(puts, (count) => count + 1);
      }),
    );
  const put = (review: Review) => write(review, (others) => pruned([review, ...others].toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))));
  const remove = (review: Review) => write(review, (others) => others);

  const live = <A, E, R>(id: string, work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => working.set(id, (working.get(id) ?? 0) + 1)),
      () => work,
      () =>
        Effect.sync(() => {
          const left = (working.get(id) ?? 1) - 1;
          if (left === 0) working.delete(id);
          else working.set(id, left);
        }),
    );

  return ReviewStore.of({ list, all, put, remove, live, changed: SubscriptionRef.changes(puts) });
});

export const layer = Layer.effect(ReviewStore, make);
