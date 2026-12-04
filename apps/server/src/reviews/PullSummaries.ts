import { join } from "node:path";
import { ReviewError } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { repoDirectory } from "./repoDirectory.ts";

// What a pull request's reviews left on it, in `.server/review-summaries/<owner>/<name>/<number>.json`,
// owner-only: who holds its summary comment and which comment it is, and the findings already left
// on its lines. Kept apart from the pull request's reviews, which are pruned to the newest 20, so
// neither is forgotten while reviews that wait for a bot pass leave nothing of their own.
// `making` is written before the App is asked for a new summary and cleared once GitHub's answer
// is kept, so one whose answer was lost, to a restart or a dropped connection, is looked for before
// another is made. Like the reviews, a record stays after its pull request closes: nothing removes
// either yet.
// The version is read first, alone. A record from a newer server is left as it is and read as
// `newer`: this one can't tell who holds that pull request's summary. One that can't be read at all
// is read as missing and rebuilt from the kept reviews, which may have been pruned past the summary,
// so it can cost one extra summary.

// Findings remembered per pull request; past this the oldest are forgotten, which costs a repeat.
export const INLINE_KEPT = 500;

const VERSION = 1;
const Holder = Schema.Struct({ by: Schema.Literals(["bot", "owner"]), id: Schema.Int, url: Schema.String });
const SummaryFile = Schema.Struct({
  v: Schema.Literal(VERSION),
  holder: Schema.NullOr(Holder),
  // When the request for the App's new summary was sent, and the review it was for.
  making: Schema.NullOr(Schema.Struct({ since: Schema.String, review: Schema.String })),
  inline: Schema.Array(Schema.String),
});
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(SummaryFile));
const decodeVersion = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ v: Schema.Number })));
export type Summary = Omit<typeof SummaryFile.Type, "v">;
export type SummaryHolder = typeof Holder.Type;
export type Read = { readonly kind: "summary"; readonly summary: Summary } | { readonly kind: "missing" } | { readonly kind: "newer" };

export class PullSummaries extends Context.Service<
  PullSummaries,
  {
    // The pull request's record; `missing` when none was written or the one written can't be read
    // as a record, which the next `set` replaces; `newer` when a newer server wrote it, which is
    // never to be replaced by this one.
    readonly get: (repo: string, number: number) => Effect.Effect<Read, ReviewError>;
    readonly set: (repo: string, number: number, summary: Summary) => Effect.Effect<void, ReviewError>;
  }
>()("runnerbox/server/reviews/PullSummaries") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const unreadable = () => new ReviewError({ reason: "unreadable" });
  const dirOf = (repo: string) => repoDirectory(join(serverDir, "review-summaries"), repo);

  const get = (repo: string, number: number) =>
    Effect.gen(function* () {
      const path = join(yield* dirOf(repo), `${number}.json`);
      const text = yield* fs.readFileString(path).pipe(
        Effect.map(Option.some),
        Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
        Effect.mapError(unreadable),
      );
      const missing: Read = { kind: "missing" };
      if (Option.isNone(text)) return missing;
      const version = decodeVersion(text.value);
      if (Option.isSome(version) && version.value.v > VERSION) return { kind: "newer" } satisfies Read;
      return yield* decodeFile(text.value).pipe(
        Effect.map(({ holder, making, inline }): Read => ({ kind: "summary", summary: { holder, making, inline } })),
        Effect.orElseSucceed(() => missing),
      );
    });

  const set = (repo: string, number: number, summary: Summary) =>
    Effect.gen(function* () {
      const dir = yield* dirOf(repo);
      const record = { v: VERSION, ...summary, inline: summary.inline.slice(-INLINE_KEPT) };
      yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(
        Effect.andThen(writeFileAtomic(fs, join(dir, `${number}.json`), `${JSON.stringify(record)}\n`)),
        Effect.mapError(unreadable),
      );
    });

  return PullSummaries.of({ get, set });
});

export const layer = Layer.effect(PullSummaries, make);
