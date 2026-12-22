import * as Effect from "effect/Effect";
import type { GitHubReply } from "../github/githubRequest.ts";
import type { MergedPull } from "./owedReviews.ts";
import { mergedPullsOf } from "./pullRequests.ts";

// One repository's pull requests merged since `since`, from its closed ones newest change first:
// one merged after `since` changed after it too, so the pages stop at the first that reaches back past it.

const PAGE = 100;
export const MERGED_PAGES = 10;

// `whole` when every merge since `since` was read. One cut short, by a `failed` page or MERGED_PAGES
// full ones, gives only what merged after the last change it read, all of which it has.
export type MergedRead = { readonly pulls: ReadonlyArray<MergedPull>; readonly whole: boolean; readonly failed: boolean };

export const readMerged = Effect.fn("readMerged")(function* (get: (path: string) => Promise<GitHubReply>, repo: string, since: number) {
  const pulls: MergedPull[] = [];
  const after = (at: number) => pulls.filter((pull) => Date.parse(pull.mergedAt) >= at);
  // When the last change read was; nothing merged before a page is read counts.
  let from = Number.POSITIVE_INFINITY;
  for (let page = 1; page <= MERGED_PAGES; page += 1) {
    const reply = yield* Effect.promise(() => get(`repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`));
    const found = reply.kind === "ok" ? mergedPullsOf(repo, reply.body) : null;
    if (found === null) return { pulls: after(from), whole: false, failed: true } satisfies MergedRead;
    pulls.push(...found.merged);
    const last = found.lastUpdated === null ? Number.NaN : Date.parse(found.lastUpdated);
    if (found.listed < PAGE || last < since) return { pulls: after(since), whole: true, failed: false } satisfies MergedRead;
    from = last;
  }
  return { pulls: after(from), whole: false, failed: false } satisfies MergedRead;
});
