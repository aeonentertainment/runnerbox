import * as Effect from "effect/Effect";
import { listPaths, MAX_READ_LINES, readLines, searchLines, type GitResult } from "../reviews/gitObjects.ts";
import * as ReviewPackages from "../reviews/packages/ReviewPackages.ts";
import type { PackageAsk } from "../reviews/packages/pickPackage.ts";
import * as ReviewRuns from "../reviews/ReviewRuns.ts";
import * as Reviews from "../reviews/Reviews.ts";
import { McpSession } from "./McpSession.ts";
import { ReviewToolkit } from "./reviewTool.ts";


// Each tool answers for the review whose turn token made the call, which the route already
// authenticated. Any other token is refused: it names no review, so it has no code to read. A
// package is read only while the owner's rules let reviews read packages.
export const layer = ReviewToolkit.toLayer(
  Effect.gen(function* () {
    const runs = yield* ReviewRuns.ReviewRuns;
    const packages = yield* ReviewPackages.ReviewPackages;
    const reviews = yield* Reviews.Reviews;
    const session = Effect.serviceOption(McpSession).pipe(
      Effect.flatMap((found) => (found._tag === "Some" ? Effect.succeed(found.value.id) : Effect.fail({ message: "Only a review's own turn can read its code." }))),
    );
    const opened = (ask: { readonly package: string; readonly version?: string; readonly ecosystem?: "npm" | "crates" }) =>
      Effect.gen(function* () {
        const id = yield* session;
        const code = yield* runs.reviewed(id);
        const { rules } = yield* reviews.settings.pipe(Effect.mapError(() => ({ message: "The review settings couldn't be read, so no package is." })));
        if (!rules.packages) return yield* Effect.fail({ message: "The owner turned off reading packages in reviews." });
        const wanted: PackageAsk = { name: ask.package, version: ask.version, ecosystem: ask.ecosystem };
        const found = yield* packages.open({ ...code, session: id }, wanted);
        // A read that fails says why in the package's terms, or to try again when the store was emptied under it.
        const answer = <A>(result: GitResult<A>): Effect.Effect<A, { readonly message: string }> =>
          result.ok ? Effect.succeed(result.value) : packages.whyUnread(found, result.why).pipe(Effect.flatMap((message) => Effect.fail({ message })));
        return { found, answer, pinned: { package: found.name, version: found.version, lockfile: found.lockfile } };
      });
    return {
      read_file: ({ path, startLine, endLine, repository }) => session.pipe(Effect.flatMap((id) => runs.readFile(id, path, startLine, endLine, repository))),
      search_code: ({ pattern, glob, ignoreCase, repository }) => session.pipe(Effect.flatMap((id) => runs.search(id, pattern, { glob, ignoreCase }, repository))),
      list_files: ({ glob, repository }) => session.pipe(Effect.flatMap((id) => runs.listFiles(id, glob, repository))),
      list_linked_repositories: () => session.pipe(Effect.flatMap((id) => runs.linkedOf(id)), Effect.map((repositories) => ({ repositories }))),
      list_package_files: ({ glob, ...ask }) =>
        opened(ask).pipe(Effect.flatMap(({ found, answer, pinned }) => Effect.promise((signal) => listPaths(found.dir, found.commit, glob, signal)).pipe(Effect.flatMap(answer), Effect.map((listed) => ({ ...pinned, ...listed, leftOut: found.leftOut }))))),
      read_package_file: ({ path, startLine, endLine, ...ask }) =>
        opened(ask).pipe(
          Effect.flatMap(({ found, answer, pinned }) =>
            Effect.promise((signal) => readLines(found.dir, found.commit, path, startLine ?? 1, endLine ?? (startLine ?? 1) + MAX_READ_LINES - 1, signal)).pipe(Effect.flatMap(answer), Effect.map((lines) => ({ ...pinned, ...lines }))),
          ),
        ),
      search_package: ({ pattern, glob, ignoreCase, ...ask }) =>
        opened(ask).pipe(Effect.flatMap(({ found, answer, pinned }) => Effect.promise((signal) => searchLines(found.dir, found.commit, pattern, { glob, ignoreCase }, signal)).pipe(Effect.flatMap(answer), Effect.map((matches) => ({ ...pinned, ...matches }))))),
      submit_review: (review) => session.pipe(Effect.flatMap((id) => runs.submit(id, review)), Effect.as({ kept: true })),
    };
  }),
);
