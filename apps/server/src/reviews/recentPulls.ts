import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { GitHubReply } from "../github/githubRequest.ts";

// How many pull requests were opened or updated in the last 30 days on each repository the App can
// see, so the first visit can tick the active ones. One search per account, sorted newest first, a
// page of 100 at a time: most looks cost one request per account against the search budget of 30 a
// minute. An account whose results weren't all read, through a failure, a limit or the cap on
// requests, gets no counts, so a count shown is never a guess.

export const RECENT_DAYS = 30;
const PER_PAGE = 100;
// The most requests one look makes, across every account.
export const RECENT_REQUESTS = 5;
// How long a look's answer, counts or none, stands before GitHub is asked again.
const FRESH_MS = 10 * 60_000;
// A look past this is given up, so the view it's part of doesn't wait on a slow search.
const LOOK_TIMEOUT = "5 seconds";

// GitHub's reply is outside input: only these fields are read.
const decodeResults = Schema.decodeUnknownOption(Schema.Struct({ total_count: Schema.Int, incomplete_results: Schema.Boolean, items: Schema.Array(Schema.Struct({ repository_url: Schema.String })) }));

type Ask = (path: string, token: string) => Promise<GitHubReply>;
export type RecentCounts = ReadonlyMap<string, number>;

// `repos` are names that passed the core's pattern. Answers null when no account was read whole.
export const makeRecentPulls = Effect.fn("RecentPulls.make")(function* (ask: Ask) {
  const looking = yield* Semaphore.make(1);
  let kept: { readonly key: string; readonly at: number; readonly counts: RecentCounts | null } | null = null;

  const lookAt = Effect.fn("RecentPulls.lookAt")(function* (repos: ReadonlyArray<string>, token: string, now: number) {
    const since = new Date(now - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
    const byOwner = Map.groupBy(repos, (repo) => repo.split("/")[0] ?? repo);
    const counts = new Map<string, number>();
    let asked = 0;
    for (const [owner, owned] of [...byOwner].toSorted(([a], [b]) => a.localeCompare(b))) {
      // GitHub names a repository in its own casing, which may differ from the installation's.
      const named = new Map(owned.map((repo) => [repo.toLowerCase(), repo]));
      const found = new Map(owned.map((repo) => [repo, 0]));
      const query = encodeURIComponent(`is:pr user:${owner} updated:>=${since}`);
      let read = 0;
      let whole = false;
      for (let page = 1; asked < RECENT_REQUESTS; page += 1) {
        asked += 1;
        const reply = yield* Effect.promise(() => ask(`search/issues?q=${query}&sort=updated&order=desc&per_page=${PER_PAGE}&page=${page}`, token));
        const body = reply.kind === "ok" ? decodeResults(reply.body) : Option.none();
        if (Option.isNone(body) || body.value.incomplete_results) break;
        for (const { repository_url } of body.value.items) {
          const repo = named.get(repository_url.split("/").slice(-2).join("/").toLowerCase());
          if (repo !== undefined) found.set(repo, (found.get(repo) ?? 0) + 1);
        }
        read += body.value.items.length;
        if (read >= body.value.total_count || body.value.items.length < PER_PAGE) {
          whole = true;
          break;
        }
      }
      if (whole) for (const [repo, count] of found) counts.set(repo, count);
    }
    return counts.size === 0 ? null : counts;
  });

  return Effect.fn("RecentPulls.counts")(function* (repos: ReadonlyArray<string>, token: string) {
    return yield* looking.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const key = repos.join(" ");
        if (kept !== null && kept.key === key && now - kept.at < FRESH_MS) return kept.counts;
        const counts = yield* lookAt(repos, token, now).pipe(Effect.timeoutOrElse({ duration: LOOK_TIMEOUT, orElse: () => Effect.succeed(null) }));
        kept = { key, at: now, counts };
        return counts;
      }),
    );
  });
});
