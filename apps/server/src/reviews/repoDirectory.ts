import { join } from "node:path";
import { ReviewError } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";

// A repository's own directory under `base`, one level per part of its name. RepoName lets `.` and
// `..` through as either part, which would name a directory outside it, so those are refused here,
// where the path is built.
export const repoDirectory = (base: string, repo: string): Effect.Effect<string, ReviewError> => {
  const parts = repo.split("/");
  return parts.length === 2 && parts.every((part) => part !== "" && part !== "." && part !== "..") ? Effect.succeed(join(base, ...parts)) : Effect.fail(new ReviewError({ reason: "unknown_repo" }));
};
