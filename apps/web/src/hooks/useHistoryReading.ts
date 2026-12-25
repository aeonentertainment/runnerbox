import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { readingLine } from "../lib/readingLine.ts";
import { historySyncAtom } from "../state/historySync.ts";
import { useActiveEnvironment } from "./useEnvironment.ts";
import { useNow } from "./useNow.ts";

// The active machine's sync of job history from GitHub, for `repo` or every repository: whether
// it's being read now, whether what's stored falls short of what's kept current, and the one line
// worth saying about it, or null with nothing to say.
export function useHistoryReading(repo: string | undefined) {
  const view = Option.getOrNull(AsyncResult.value(useAtomValue(historySyncAtom(useActiveEnvironment().environment?.environmentId ?? ""))));
  const now = useNow(30_000);
  return {
    reading: view?.repos.some((each) => each.reading && (repo === undefined || each.repo === repo)) ?? false,
    partial: view?.repos.some((each) => !each.complete && each.readAt !== null && (repo === undefined || each.repo === repo)) ?? false,
    // Whether `repo` is private, or null when no read has said.
    isPrivate: view?.repos.find((each) => each.repo === repo)?.isPrivate ?? null,
    line: view === null ? null : readingLine(view, repo, now),
  };
}
