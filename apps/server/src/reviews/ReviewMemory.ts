import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { MAX_MEMORY_RULES, MemoryRule, type MemoryRuleFrom, type RepoMemory, ReviewError } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { Session } from "../auth/AuthStore.ts";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { draftedFrom } from "./openFindings.ts";
import * as Reviews from "./Reviews.ts";
import * as ReviewStore from "./ReviewStore.ts";

// Each repository's rules for its reviewer, in `.server/review-memory.json`.
const MemoryFile = Schema.Struct({ v: Schema.Literal(1), repos: Schema.Record(Schema.String, Schema.Array(MemoryRule)) });
type MemoryFile = typeof MemoryFile.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(MemoryFile));
const NONE: MemoryFile = { v: 1, repos: {} };
// GitHub's longest owner (39) and repository (100) names, with the slash.
const MAX_REPO_NAME = 140;
type Caller = Pick<Session, "proofKeyThumbprint" | "keyFrom">;

export class ReviewMemory extends Context.Service<
  ReviewMemory,
  {
    readonly all: Effect.Effect<ReadonlyArray<RepoMemory>, ReviewError>;
    // The rules a review of `repo` is told, oldest first.
    readonly rulesOf: (repo: string) => Effect.Effect<ReadonlyArray<MemoryRule>, ReviewError>;
    // Through Connect, both need the repository's account approved for it (Reviews.approved).
    // `from` is the pull request a rule was kept from by "Not a problem", which it may dismiss on;
    // the rule takes the marks of the finding it was drafted from there (MemoryRule.linkedFrom).
    readonly remember: (repo: string, text: string, caller: Caller, from?: MemoryRuleFrom) => Effect.Effect<ReadonlyArray<RepoMemory>, ReviewError>;
    readonly forget: (repo: string, id: string, caller: Caller) => Effect.Effect<ReadonlyArray<RepoMemory>, ReviewError>;
    // A rule's words changed in place, keeping its ID, when it was added, where from and its marks,
    // whatever the new words are. A rule that's gone changes nothing.
    readonly reword: (repo: string, id: string, text: string, caller: Caller) => Effect.Effect<ReadonlyArray<RepoMemory>, ReviewError>;
  }
>()("runnerbox/server/reviews/ReviewMemory") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const path = join(serverDir, "review-memory.json");
  const unreadable = () => new ReviewError({ reason: "unreadable" });
  const lock = yield* Semaphore.make(1);
  const reviews = yield* Reviews.Reviews;
  const store = yield* ReviewStore.ReviewStore;

  const read = fs.readFileString(path).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
    Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value) : Effect.succeed(NONE))),
    Effect.mapError(unreadable),
  );
  const write = (file: MemoryFile) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify(file, null, 2)}\n`)), Effect.mapError(unreadable));
  const listed = (file: MemoryFile): ReadonlyArray<RepoMemory> =>
    Object.entries(file.repos)
      .filter(([, rules]) => rules.length > 0)
      .map(([repo, rules]) => ({ repo, rules }))
      .toSorted((a, b) => a.repo.localeCompare(b.repo));
  const change = (update: (file: MemoryFile) => Effect.Effect<MemoryFile, ReviewError>) =>
    lock.withPermits(1)(read.pipe(Effect.flatMap(update), Effect.tap(write), Effect.map(listed)));

  // Only a repository with reviews on, so the file holds rules for repositories the owner chose,
  // not any name a client sends.
  const remember = Effect.fn("ReviewMemory.remember")(function* (repo: string, text: string, caller: Caller, from?: MemoryRuleFrom) {
    yield* reviews.approved(repo, caller);
    if (repo.length > MAX_REPO_NAME || !(yield* reviews.settings).repos.includes(repo)) return yield* new ReviewError({ reason: "reviews_off" });
    const addedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    // A rule drafted from a finding carries its marks, from any of the pull request's reviews. One
    // whose words match no finding's draft, such as one edited before it was kept, may still copy a
    // title, so it carries the marks of every marked finding there.
    const found = from === undefined ? [] : (yield* store.list(repo, from.number)).flatMap((review) => [...review.findings, ...(review.carried ?? []), ...(review.fixed ?? []), ...(review.dismissed ?? [])]);
    const drafted = found.filter(draftedFrom(text.trim()));
    const marks = [...new Set((drafted.length > 0 ? drafted : found).flatMap((finding) => finding.linkedFrom ?? []))];
    return yield* change((file) => {
      const rules = file.repos[repo] ?? [];
      if (rules.length >= MAX_MEMORY_RULES) return Effect.fail(new ReviewError({ reason: "memory_full" }));
      return Effect.succeed({ ...file, repos: { ...file.repos, [repo]: [...rules, { id: randomUUID(), text: text.trim(), addedAt, ...(from === undefined ? {} : { from }), ...(marks.length > 0 ? { linkedFrom: marks } : {}) }] } });
    });
  });

  const forget = Effect.fn("ReviewMemory.forget")(function* (repo: string, id: string, caller: Caller) {
    yield* reviews.approved(repo, caller);
    return yield* change((file) => Effect.succeed({ ...file, repos: { ...file.repos, [repo]: (file.repos[repo] ?? []).filter((rule) => rule.id !== id) } }));
  });

  const reword = Effect.fn("ReviewMemory.reword")(function* (repo: string, id: string, text: string, caller: Caller) {
    yield* reviews.approved(repo, caller);
    return yield* change((file) => Effect.succeed({ ...file, repos: { ...file.repos, [repo]: (file.repos[repo] ?? []).map((rule) => (rule.id === id ? { ...rule, text: text.trim() } : rule)) } }));
  });

  return ReviewMemory.of({
    all: read.pipe(Effect.map(listed)),
    rulesOf: (repo) => read.pipe(Effect.map((file) => file.repos[repo] ?? [])),
    remember,
    forget,
    reword,
  });
});

export const layer = Layer.effect(ReviewMemory, make);
