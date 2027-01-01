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
import { repoDirectory } from "../repoDirectory.ts";
import * as Reviews from "../Reviews.ts";
import { headOf, lookUpRepository, type Repository } from "./githubRepository.ts";
import { linkRefused, type Visibility } from "./linkRule.ts";

// Each repository's linked repositories, with its own GitHub ID when they were set, in
// `.server/review-links.json`.
const Entry = Schema.Struct({ reviewedId: Schema.Int, links: Schema.Array(ReviewLink) });
type Entry = typeof Entry.Type;
const LinksFile = Schema.Struct({ v: Schema.Literal(1), repos: Schema.Record(Schema.String, Entry) });
type LinksFile = typeof LinksFile.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(LinksFile));
const NONE: LinksFile = { v: 1, repos: {} };
type Caller = Pick<Session, "proofKeyThumbprint" | "keyFrom">;

// A linked repository a review may read now, at its default branch's head, and one it may not, with
// why. The why is a fixed phrase that names nothing, for the app only, so it never names a repository
// the reviewed one's readers can't see, and never outgrows what a review keeps.
export type LinkedForReview = { readonly repo: string; readonly id: number; readonly commit: string; readonly note: string; readonly public: boolean };
export type SkippedLink = { readonly repo: string; readonly why: string };
export const SKIPPED = {
  reviewedChanged: "The repository under review isn't the one these were linked to.",
  unanswered: "GitHub didn't answer about it.",
  gone: "GitHub has no repository there that the server's sign-in can read.",
  notInstalled: "The App isn't installed on it any more.",
  changed: "Who can see it has changed since it was linked.",
  unfetched: "Its code couldn't be fetched from GitHub.",
  slow: "Fetching the linked repositories took too long.",
} as const;

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const refused = (said: string, reason: "link_refused" | "link_unconfirmed" = "link_refused") => new ReviewError({ reason, said: said.slice(0, 500) });

// The repositories a repository's reviewer may also read, which the owner links and the server
// checks when they're linked, at every review, and again just before anything a review read in one
// that isn't public is posted or given to a later reviewer (`allowedNow`), through the server's
// GitHub sign-in: only repositories the App is installed on, which the sign-in can read.
export class ReviewLinks extends Context.Service<
  ReviewLinks,
  {
    readonly of: (repo: string) => Effect.Effect<ReviewLinksView, ReviewError>;
    // The links of a repository with reviews on, put in place whole. Each is looked up by name, kept
    // by GitHub's ID, and refused, saying why, when the rule doesn't allow it: `link_unconfirmed` when
    // all it lacks is the owner's tick on one not linked before. One that isn't public
    // needs `nonPublic`, a session that may change access, which a Connect session never is. Through
    // Connect, the reviewed and every linked repository's account must be approved (Reviews.approved).
    // A repository no longer linked has its fetched code removed, unless it's reviewed itself.
    readonly set: (repo: string, asks: ReadonlyArray<ReviewLinkAsk>, caller: Caller, may: { readonly nonPublic: boolean }) => Effect.Effect<ReviewLinksView, ReviewError>;
    // For a review of `repo`: each link looked up again by its ID, the rule checked against both
    // repositories as they are now, and its default branch's head. One that doesn't pass, or that
    // GitHub doesn't answer about, is skipped, and the review runs without it.
    readonly forReview: (repo: string, reached: GitHub.Reach) => Effect.Effect<{ readonly available: ReadonlyArray<LinkedForReview>; readonly skipped: ReadonlyArray<SkippedLink> }>;
    // Whether what a review of `repo` read in the linked repositories `linked` (by GitHub ID, and the
    // name read under, when known) may be posted on GitHub, or given to a later reviewer, now: each is
    // still linked, `repo` is still the repository they were linked to, and the rule holds for both
    // as GitHub says they are now. Null when it may; else why not, as a fixed phrase, SKIPPED.unanswered
    // only when GitHub gave no answer. Every path that posts a review's words, and the one that
    // carries findings to a later reviewer, asks it first.
    readonly allowedNow: (repo: string, linked: ReadonlyArray<{ readonly id: number; readonly name?: string }>) => Effect.Effect<string | null>;
    // The same question for each of `linked` apart, asking GitHub about `repo` once: which may not
    // be posted now, by ID, each with why. Empty when all may.
    readonly refusedOf: (repo: string, linked: ReadonlyArray<{ readonly id: number; readonly name?: string }>) => Effect.Effect<ReadonlyMap<number, string>>;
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
  const entryOf = (repo: string) => read.pipe(Effect.orElseSucceed(() => NONE), Effect.map((file): Entry | undefined => file.repos[repo]));
  const visibility = (found: Repository): { readonly repo: string; readonly visibility: Visibility } => ({ repo: found.fullName, visibility: found.visibility });

  const of = (repo: string) => read.pipe(Effect.map((file) => ({ repo, ...(file.repos[repo] ?? { links: [] }) })));

  const set = Effect.fn("ReviewLinks.set")(function* (repo: string, asks: ReadonlyArray<ReviewLinkAsk>, caller: Caller, may: { readonly nonPublic: boolean }) {
    yield* reviews.approved(repo, caller);
    for (const ask of asks) yield* reviews.approved(ask.repo, caller);
    const settings = yield* reviews.settings;
    if (!settings.repos.includes(repo)) return yield* new ReviewError({ reason: "reviews_off" });
    const reached = yield* github.reach.pipe(Effect.mapError(Reviews.withoutGitHub));
    if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
    const reviewed = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: repo }));
    if (!reviewed.ok) return yield* refused(`Couldn't tell who can see ${repo}: ${reviewed.why}.`);
    const known = (yield* entryOf(repo))?.links ?? [];
    const links: ReviewLink[] = [];
    for (const ask of asks) {
      if (sameName(ask.repo, repo) || links.some((link) => sameName(link.repo, ask.repo))) continue;
      if (!reached.repos.some((installed) => sameName(installed, ask.repo))) return yield* refused(`The App isn't installed on ${ask.repo}, so the server's sign-in can't read it.`);
      const linked = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: ask.repo }));
      if (!linked.ok) return yield* refused(`${ask.repo} can't be linked: ${linked.why}.`);
      const isPublic = linked.value.visibility === "public";
      if (!isPublic && !may.nonPublic) return yield* refused(`${linked.value.fullName} isn't public, and only a session that may change access can link one that isn't, which a Connect session never is.`);
      const why = linkRefused(visibility(reviewed.value), visibility(linked.value), ask.sameReaders);
      // Only the owner's tick is missing, on a repository being linked anew, so an app can offer it.
      // One already linked without it was public then, and is unlinked and linked again to be ticked.
      const unconfirmed = reviewed.value.visibility !== "public" && !known.some((link) => link.id === linked.value.id);
      if (why !== null) return yield* refused(why, unconfirmed ? "link_unconfirmed" : "link_refused");
      // The owner's word is kept only for a repository that needs it, so a public one that later
      // turns private doesn't arrive already confirmed.
      links.push({ repo: linked.value.fullName, id: linked.value.id, note: ask.note.trim(), sameReaders: isPublic ? false : ask.sameReaders });
    }
    const before = yield* lock.withPermits(1)(
      read.pipe(
        Effect.flatMap((file) => {
          const earlier = file.repos[repo]?.links ?? [];
          return write({ ...file, repos: { ...file.repos, [repo]: { reviewedId: reviewed.value.id, links } } }).pipe(Effect.as(earlier));
        }),
      ),
    );
    // Code fetched for a link that's gone is removed, unless that repository is reviewed itself,
    // whose code is its own reviews'.
    for (const gone of before.filter((link) => !links.some((each) => each.id === link.id) && !settings.repos.some((each) => sameName(each, link.repo)))) {
      const dir = yield* repoDirectory(join(serverDir, "review-code"), gone.repo).pipe(Effect.orElseSucceed(() => null));
      if (dir !== null) yield* fs.remove(dir, { recursive: true }).pipe(Effect.ignore);
    }
    return { repo, reviewedId: reviewed.value.id, links };
  });

  // Whether `linked` may reach `repo`'s readers now, by GitHub as it is now. `reviewed` when the
  // reviewed repository was already looked up.
  const check = (repo: string, entry: Entry | undefined, linked: ReadonlyArray<{ readonly id: number; readonly name?: string }>, reached: GitHub.Reach, reviewed: Repository) =>
    Effect.gen(function* () {
      if (entry === undefined || entry.reviewedId !== reviewed.id) return SKIPPED.reviewedChanged;
      for (const each of linked) {
        const link = entry.links.find((candidate) => candidate.id === each.id);
        if (link === undefined) return SKIPPED.changed;
        const found = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { id: each.id }));
        if (!found.ok) return found.unanswered ? SKIPPED.unanswered : SKIPPED.gone;
        if (each.name !== undefined && !sameName(each.name, found.value.fullName)) return SKIPPED.changed;
        if (!reached.repos.some((installed) => sameName(installed, found.value.fullName))) return SKIPPED.notInstalled;
        if (linkRefused(visibility(reviewed), visibility(found.value), link.sameReaders) !== null) return SKIPPED.changed;
      }
      return null;
    });

  const allowedNow = (repo: string, linked: ReadonlyArray<{ readonly id: number; readonly name?: string }>) =>
    Effect.gen(function* () {
      if (linked.length === 0) return null;
      const reached = yield* github.reach.pipe(Effect.orElseSucceed(() => null));
      if (reached === null) return SKIPPED.unanswered;
      const reviewed = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: repo }));
      if (!reviewed.ok) return reviewed.unanswered ? SKIPPED.unanswered : SKIPPED.gone;
      return yield* check(repo, yield* entryOf(repo), linked, reached, reviewed.value);
    });

  const refusedOf = (repo: string, linked: ReadonlyArray<{ readonly id: number; readonly name?: string }>) =>
    Effect.gen(function* () {
      const every = (why: string): ReadonlyMap<number, string> => new Map(linked.map((each) => [each.id, why]));
      if (linked.length === 0) return every(SKIPPED.unanswered);
      const reached = yield* github.reach.pipe(Effect.orElseSucceed(() => null));
      if (reached === null) return every(SKIPPED.unanswered);
      const reviewed = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: repo }));
      if (!reviewed.ok) return every(reviewed.unanswered ? SKIPPED.unanswered : SKIPPED.gone);
      const entry = yield* entryOf(repo);
      const refused = new Map<number, string>();
      for (const each of linked) {
        const why = yield* check(repo, entry, [each], reached, reviewed.value);
        if (why !== null) refused.set(each.id, why);
      }
      return refused;
    });

  const forReview = (repo: string, reached: GitHub.Reach) =>
    Effect.gen(function* () {
      const entry = yield* entryOf(repo);
      const links = entry?.links ?? [];
      if (links.length === 0) return { available: [], skipped: [] };
      const reviewed = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { name: repo }));
      if (!reviewed.ok) return { available: [], skipped: links.map((link) => ({ repo: link.repo, why: SKIPPED.unanswered })) };
      const available: LinkedForReview[] = [];
      const skipped: SkippedLink[] = [];
      for (const link of links) {
        const why = yield* check(repo, entry, [{ id: link.id }], reached, reviewed.value);
        if (why !== null) {
          skipped.push({ repo: link.repo, why });
          continue;
        }
        const linked = yield* Effect.promise(() => lookUpRepository(apiBase, reached.token, { id: link.id }));
        const head = linked.ok ? yield* Effect.promise(() => headOf(apiBase, reached.token, linked.value)) : null;
        if (!linked.ok || head === null || !head.ok) skipped.push({ repo: link.repo, why: SKIPPED.unanswered });
        else available.push({ repo: linked.value.fullName, id: link.id, commit: head.value, note: link.note, public: linked.value.visibility === "public" });
      }
      return { available, skipped };
    });

  return ReviewLinks.of({ of, set, forReview, allowedNow, refusedOf });
});

export const layer = Layer.effect(ReviewLinks, make);
