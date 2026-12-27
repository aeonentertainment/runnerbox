import { join } from "node:path";
import { ReviewError, ReviewLink, type ReviewLinkAsk, type ReviewLinks as ReviewLinksView } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { Session } from "../../auth/AuthStore.ts";
import { writeFileAtomic } from "../../config/atomicWrite.ts";
import * as ServerPaths from "../../config/ServerPaths.ts";
import * as GitHub from "../../github/GitHub.ts";
import { QueueConfig } from "../../runners/QueueConfig.ts";
import * as Reviews from "../Reviews.ts";
import { headOf, lookUpRepository } from "./githubRepository.ts";
import { linkRefused } from "./linkRule.ts";

// Each repository's linked repositories, in `.server/review-links.json`.
const LinksFile = Schema.Struct({ v: Schema.Literal(1), repos: Schema.Record(Schema.String, Schema.Array(ReviewLink)) });
type LinksFile = typeof LinksFile.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(LinksFile));
const NONE: LinksFile = { v: 1, repos: {} };
type Caller = Pick<Session, "proofKeyThumbprint" | "keyFrom">;

// A linked repository a review may read now, at its default branch's head, and one it may not, with
// why. The why is for the app only: it may name a repository the reviewed one's readers can't see,
// so it's never given to the reviewer or put on GitHub.
export type LinkedForReview = { readonly repo: string; readonly id: number; readonly commit: string; readonly note: string };
export type SkippedLink = { readonly repo: string; readonly why: string };

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const refused = (said: string) => new ReviewError({ reason: "link_refused", said: said.slice(0, 500) });

// The repositories a repository's reviewer may also read, which the owner links and the server
// checks when they're linked and again at every review (linkRule.ts), through the server's GitHub
// sign-in: only repositories the App is installed on, which the sign-in can read.
export class ReviewLinks extends Context.Service<
  ReviewLinks,
  {
    readonly of: (repo: string) => Effect.Effect<ReviewLinksView, ReviewError>;
    // The links of a repository with reviews on, put in place whole. Each is looked up by name, kept
    // by GitHub's ID, and refused, saying why, when the rule doesn't allow it. Through Connect, the
    // reviewed and every linked repository's account must be approved (Reviews.approved).
    readonly set: (repo: string, asks: ReadonlyArray<ReviewLinkAsk>, caller: Caller) => Effect.Effect<ReviewLinksView, ReviewError>;
    // For a review of `repo`: each link looked up again by its ID, the rule checked against both
    // repositories as they are now, and its default branch's head. One that doesn't pass, or that
    // GitHub doesn't answer about, is skipped, and the review runs without it.
    readonly forReview: (repo: string, reached: GitHub.Reach) => Effect.Effect<{ readonly available: ReadonlyArray<LinkedForReview>; readonly skipped: ReadonlyArray<SkippedLink> }>;
  }
>()("runnerbox/server/reviews/ReviewLinks") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const { apiBase } = yield* QueueConfig;
  const github = yield* GitHub.GitHub;
  const reviews = yield* Reviews.Reviews;
  const path = join(serverDir, "review-links.json");
  const unreadable = () => new ReviewError({ reason: "unreadable" });
  const lock = yield* Semaphore.make(1);

  const read = fs.readFileString(path).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
    Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value) : Effect.succeed(NONE))),
    Effect.mapError(unreadable),
  );
  const write = (file: LinksFile) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify(file, null, 2)}\n`)), Effect.mapError(unreadable));

  const of = (repo: string) => read.pipe(Effect.map((file) => ({ repo, links: file.repos[repo] ?? [] })));

  const set = Effect.fn("ReviewLinks.set")(function* (repo: string, asks: ReadonlyArray<ReviewLinkAsk>, caller: Caller) {
    yield* reviews.approved(repo, caller);
    for (const ask of asks) yield* reviews.approved(ask.repo, caller);
    if (!(yield* reviews.settings).repos.includes(repo)) return yield* new ReviewError({ reason: "reviews_off" });
    const reached = yield* github.reach.pipe(Effect.mapError(Reviews.withoutGitHub));
    if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
    const reviewed = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: repo }));
    if (!reviewed.ok) return yield* refused(`Couldn't tell who can see ${repo}: ${reviewed.why}.`);
    const links: ReviewLink[] = [];
    for (const ask of asks) {
      if (sameName(ask.repo, repo) || links.some((link) => sameName(link.repo, ask.repo))) continue;
      if (!reached.repos.some((installed) => sameName(installed, ask.repo))) return yield* refused(`The App isn't installed on ${ask.repo}, so the server's sign-in can't read it.`);
      const linked = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: ask.repo }));
      if (!linked.ok) return yield* refused(`${ask.repo} can't be linked: ${linked.why}.`);
      const why = linkRefused({ repo: reviewed.value.fullName, visibility: reviewed.value.visibility }, { repo: linked.value.fullName, visibility: linked.value.visibility }, ask.sameReaders);
      if (why !== null) return yield* refused(why);
      links.push({ repo: linked.value.fullName, id: linked.value.id, note: ask.note.trim(), sameReaders: ask.sameReaders });
    }
    yield* lock.withPermits(1)(read.pipe(Effect.flatMap((file) => write({ ...file, repos: { ...file.repos, [repo]: links } }))));
    return { repo, links };
  });

  const forReview = (repo: string, reached: GitHub.Reach) =>
    Effect.gen(function* () {
      const links = (yield* read.pipe(Effect.orElseSucceed(() => NONE))).repos[repo] ?? [];
      if (links.length === 0) return { available: [], skipped: [] };
      const reviewed = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: repo }));
      if (!reviewed.ok) return { available: [], skipped: links.map((link) => ({ repo: link.repo, why: `Couldn't tell who can see ${repo} now: ${reviewed.why}.` })) };
      const available: LinkedForReview[] = [];
      const skipped: SkippedLink[] = [];
      for (const link of links) {
        const linked = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { id: link.id }));
        if (!linked.ok) {
          skipped.push({ repo: link.repo, why: `${linked.why}.` });
          continue;
        }
        if (!reached.repos.some((installed) => sameName(installed, linked.value.fullName))) {
          skipped.push({ repo: link.repo, why: "The App isn't installed on it any more." });
          continue;
        }
        const why = linkRefused({ repo: reviewed.value.fullName, visibility: reviewed.value.visibility }, { repo: linked.value.fullName, visibility: linked.value.visibility }, link.sameReaders);
        if (why !== null) {
          skipped.push({ repo: link.repo, why: `Who can see it has changed: ${why}` });
          continue;
        }
        const head = yield* Effect.promise(() => headOf(apiBase, reached.token, linked.value));
        if (!head.ok) skipped.push({ repo: link.repo, why: `${head.why}.` });
        else available.push({ repo: linked.value.fullName, id: link.id, commit: head.value, note: link.note });
      }
      return { available, skipped };
    });

  return ReviewLinks.of({ of, set, forReview });
});

export const layer = Layer.effect(ReviewLinks, make);
