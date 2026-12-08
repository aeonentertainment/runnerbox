import type { RecentPull } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { GitHubReply } from "../github/githubRequest.ts";

// How many pull requests were opened in the last 30 days on each repository asked about, so the
// first visit to Repositories can tick the active ones. Repositories are named with `repo:`
// qualifiers, which GitHub ORs, several to a search, and each search reads one page of 100. A
// search read whole counts each of its repositories; one cut short, by a page full or GitHub's own
// time limit, marks the repositories seen in it "some" and the rest not counted (null).

export const RECENT_DAYS = 30;
const PER_PAGE = 100;
// The most searches one ask makes; repositories past them aren't counted.
export const RECENT_REQUESTS = 5;
// GitHub refuses a query longer than 256 characters, qualifiers not counted. Counting them too keeps
// every query inside the limit however it's measured.
export const QUERY_CHARS = 256;
// How long an answer stands for the same repositories and sign-in before GitHub is asked again.
export const RECENT_FRESH_MS = 10 * 60_000;
// An ask past this answers null, so the page isn't kept waiting; a search past it counts nothing.
export const RECENT_TIMEOUT_MS = 5_000;

// GitHub's reply is outside input: only these fields are read, and nothing of it is kept but the counts.
const decodeResults = Schema.decodeUnknownOption(Schema.Struct({ total_count: Schema.Int, incomplete_results: Schema.Boolean, items: Schema.Array(Schema.Struct({ repository_url: Schema.String })) }));

type Ask = (path: string, token: string, signal: AbortSignal) => Promise<GitHubReply>;
// What one ask counts: installed repositories, and the signed-in user's token to search as.
type Listed = { readonly repos: ReadonlyArray<string>; readonly token: string };
// A search started for one list and sign-in at `at`, which every ask for them until it's stale awaits.
type Look = { readonly at: number; readonly answer: Deferred.Deferred<ReadonlyArray<RecentPull>> };

const notCounted = (repos: ReadonlyArray<string>): Array<RecentPull> => repos.map((repo) => ({ repo, opened: null }));

const queryOf = (fixed: string, batch: ReadonlyArray<string>) => `${fixed}${batch.map((repo) => ` repo:${repo}`).join("")}`;

// The repositories split into searches whose query fits QUERY_CHARS, in the order given.
const batches = (repos: ReadonlyArray<string>, fixed: string) =>
  repos.reduce<string[][]>((all, repo) => {
    const last = all.at(-1);
    if (last !== undefined && queryOf(fixed, [...last, repo]).length <= QUERY_CHARS) last.push(repo);
    else all.push([repo]);
    return all;
  }, []);

// One search's answer for its repositories. GitHub may name a repository in its own casing.
const countedFrom = (batch: ReadonlyArray<string>, reply: GitHubReply): Array<RecentPull> => {
  const results = reply.kind === "ok" ? decodeResults(reply.body) : Option.none();
  if (Option.isNone(results)) return notCounted(batch);
  const named = new Map(batch.map((repo) => [repo.toLowerCase(), repo]));
  const seen = new Map<string, number>();
  for (const { repository_url } of results.value.items) {
    const repo = named.get(repository_url.split("/").slice(-2).join("/").toLowerCase());
    if (repo !== undefined) seen.set(repo, (seen.get(repo) ?? 0) + 1);
  }
  const whole = !results.value.incomplete_results && results.value.items.length >= results.value.total_count;
  return batch.map((repo) => ({ repo, opened: whole ? (seen.get(repo) ?? 0) : seen.has(repo) ? "some" : null }));
};

// `repos` are names that passed the core's pattern. A list's search runs once, detached from every
// caller, and each ask for the same list and sign-in within RECENT_FRESH_MS awaits that one answer,
// so a caller that gives up or is interrupted never causes another search. Searches run one at a time.
export const makeRecentPulls = Effect.fn("RecentPulls.make")(function* (ask: Ask) {
  const scope = yield* Effect.scope;
  const searching = yield* Semaphore.make(1);
  const looks = yield* Ref.make<ReadonlyMap<string, Look>>(new Map());

  const search = Effect.fn("RecentPulls.search")(function* (repos: ReadonlyArray<string>, token: string, now: number) {
    const since = new Date(now - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
    // `is:pull-request` and not `is:pr`: GitHub requires one of `is:issue` or `is:pull-request` from an App's user token.
    const fixed = `is:pull-request created:>=${since}`;
    const answer: RecentPull[] = [];
    for (const [index, batch] of batches(repos, fixed).entries()) {
      if (index >= RECENT_REQUESTS) {
        answer.push(...notCounted(batch));
        continue;
      }
      const query = encodeURIComponent(queryOf(fixed, batch));
      // The signal aborts the request when the search is interrupted, as its time limit does.
      answer.push(...countedFrom(batch, yield* Effect.promise((signal) => ask(`search/issues?q=${query}&per_page=${PER_PAGE}`, token, signal))));
    }
    return answer;
  });

  // The look for this list and sign-in: the one kept while fresh, or a new one whose search starts in
  // the service's scope. Uninterruptible, so a look is never kept without its search.
  const lookFor = ({ repos, token }: Listed) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        // The token stands for the sign-in, so another user's ask never reads this one's counts.
        const key = `${token} ${repos.join(" ")}`;
        const started = yield* Deferred.make<ReadonlyArray<RecentPull>>();
        const look = yield* Ref.modify(looks, (all): readonly [Look, ReadonlyMap<string, Look>] => {
          const kept = all.get(key);
          if (kept !== undefined && now - kept.at < RECENT_FRESH_MS) return [kept, all];
          const fresh = { at: now, answer: started };
          return [fresh, new Map([...[...all].filter(([, each]) => now - each.at < RECENT_FRESH_MS), [key, fresh]])];
        });
        if (look.answer === started) {
          yield* search(repos, token, now).pipe(
            Effect.timeoutOrElse({ duration: RECENT_TIMEOUT_MS, orElse: () => Effect.succeed(notCounted(repos)) }),
            searching.withPermits(1),
            Effect.flatMap((answer) => Deferred.succeed(started, answer)),
            Effect.forkIn(scope),
          );
        }
        return look.answer;
      }),
    );

  // One ask: `listed` finds what to count, then the answer for it. The whole ask, waiting for the
  // list, a search queued ahead and its own, takes at most RECENT_TIMEOUT_MS, or answers null.
  return <E, R>(listed: Effect.Effect<Listed, E, R>) =>
    Effect.gen(function* () {
      const { repos, token } = yield* listed;
      if (repos.length === 0) return [];
      return yield* Deferred.await(yield* lookFor({ repos, token }));
    }).pipe(
      Effect.timeoutOrElse({ duration: RECENT_TIMEOUT_MS, orElse: () => Effect.succeed(null) }),
      Effect.withSpan("RecentPulls.ask"),
    );
});
