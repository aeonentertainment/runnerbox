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

// Who holds each pull request's summary comment, and which comment it is, in
// `.server/review-summaries/<owner>/<name>/<number>.json`, owner-only. Kept apart from the pull
// request's reviews, which are pruned to the newest 20, so the summary isn't forgotten while
// reviews that wait for a bot pass leave no comment of their own.
// `making` is written before the App is asked for a new summary and cleared once GitHub's answer
// is kept, so one whose answer was lost, to a restart or a dropped connection, is looked for among
// the App's own comments before another is made.

const Holder = Schema.Struct({ by: Schema.Literals(["bot", "owner"]), id: Schema.Int, url: Schema.String });
const SummaryFile = Schema.Struct({ v: Schema.Literal(1), holder: Schema.NullOr(Holder), making: Schema.NullOr(Schema.Struct({ since: Schema.String })) });
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(SummaryFile));
export type Summary = Omit<typeof SummaryFile.Type, "v">;
export type SummaryHolder = typeof Holder.Type;

export class PullSummaries extends Context.Service<
  PullSummaries,
  {
    // The pull request's record, or null when none was ever written.
    readonly get: (repo: string, number: number) => Effect.Effect<Summary | null, ReviewError>;
    readonly set: (repo: string, number: number, summary: Summary) => Effect.Effect<void, ReviewError>;
  }
>()("runnerbox/server/reviews/PullSummaries") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const unreadable = () => new ReviewError({ reason: "unreadable" });
  // `repo` has passed RepoName, so its two parts are safe as directory names.
  const dirOf = (repo: string) => join(serverDir, "review-summaries", ...repo.split("/"));
  const pathOf = (repo: string, number: number) => join(dirOf(repo), `${number}.json`);

  const get = (repo: string, number: number) =>
    fs.readFileString(pathOf(repo, number)).pipe(
      Effect.map(Option.some),
      Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none<string>()) : Effect.fail(error))),
      Effect.flatMap((text) => (Option.isSome(text) ? decodeFile(text.value).pipe(Effect.map(({ holder, making }): Summary => ({ holder, making }))) : Effect.succeed(null))),
      Effect.mapError(unreadable),
    );

  const set = (repo: string, number: number, summary: Summary) =>
    fs.makeDirectory(dirOf(repo), { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(writeFileAtomic(fs, pathOf(repo, number), `${JSON.stringify({ v: 1, ...summary })}\n`)),
      Effect.mapError(unreadable),
    );

  return PullSummaries.of({ get, set });
});

export const layer = Layer.effect(PullSummaries, make);
