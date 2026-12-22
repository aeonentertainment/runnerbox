import * as Effect from "effect/Effect";
import type { Reply } from "../github/githubReader.ts";
import type { MergedPull } from "./owedReviews.ts";
import { mergedPullsOf } from "./pullRequests.ts";

// The pull requests that merged on one repository since a moment, for the pass to work out what it
// owes (owedReviews.ts). GitHub lists closed pull requests by when they last changed, newest first,
// and one that merged after `since` changed after it too, so pages are read until one reaches back
// past `since`. A comment on an old pull request moves it up the list, which makes the read longer,
// never wrong. A read cut short, by a page GitHub didn't give or MERGED_PAGES full ones, still has
// every pull request that merged after the last change it read, so it gives only those.

const PAGE = 100;
// Most repositories need one page for a week and a day of closed pull requests. Pages GitHub hasn't
// changed since the last read come back as 304s, which don't count against the owner's budget.
export const MERGED_PAGES = 10;

// `whole` when every pull request that merged since `since` is in `pulls`.
export type MergedRead = { readonly pulls: ReadonlyArray<MergedPull>; readonly whole: boolean };

export const readMerged = Effect.fn("readMerged")(function* (get: (path: string) => Promise<Reply>, repo: string, since: number) {
  const pulls: MergedPull[] = [];
  // When the last change read was, which every merge after is in `pulls`; null before a page is read.
  let from: number | null = null;
  let whole = false;
  for (let page = 1; page <= MERGED_PAGES; page += 1) {
    const reply = yield* Effect.promise(() => get(`repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`));
    const found = reply.kind === "ok" ? mergedPullsOf(repo, reply.body) : null;
    if (found === null) break;
    pulls.push(...found.merged);
    const last = found.lastUpdated === null ? Number.NaN : Date.parse(found.lastUpdated);
    if (found.listed < PAGE || last < since) {
      whole = true;
      break;
    }
    from = last;
  }
  const after = whole ? since : from;
  return { pulls: after === null ? [] : pulls.filter((pull) => Date.parse(pull.mergedAt) >= after), whole } satisfies MergedRead;
});
