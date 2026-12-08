import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import type { GitHubReply } from "../github/githubRequest.ts";
import { makeRecentPulls, QUERY_CHARS, RECENT_REQUESTS } from "./recentPulls.ts";

const results = (repos: ReadonlyArray<string>, options: { total?: number; incomplete?: boolean } = {}): GitHubReply => ({
  kind: "ok",
  body: { total_count: options.total ?? repos.length, incomplete_results: options.incomplete ?? false, items: repos.map((repo) => ({ repository_url: `https://api.example/repos/${repo}` })) },
});

// A search that answers each query by the repositories it names, on a test clock. `asked` keeps
// each query, `tokens` the token it ran as, and `signals` its abort signal.
const searching = (answer: (named: ReadonlyArray<string>) => GitHubReply | Promise<GitHubReply>) => {
  const asked: string[] = [];
  const tokens: string[] = [];
  const signals: AbortSignal[] = [];
  const ask = async (path: string, token: string, signal: AbortSignal) => {
    const query = new URL(path, "https://api.example/").searchParams.get("q") ?? "";
    asked.push(query);
    tokens.push(token);
    signals.push(signal);
    return answer([...query.matchAll(/repo:(\S+)/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1]])));
  };
  const run = <A>(use: (recent: Effect.Success<ReturnType<typeof makeRecentPulls>>) => Effect.Effect<A>) => Effect.runPromise(Effect.scoped(Effect.flatMap(makeRecentPulls(ask), use)).pipe(Effect.provide(TestClock.layer())));
  return { asked, tokens, signals, run };
};

// One ask for `repos`, listed at once, as `token`.
const of = (repos: ReadonlyArray<string>, token = "token") => Effect.succeed({ repos, token });

test("only the repositories asked about are searched, by pull requests opened in 30 days, and each in a search read whole gets its count", async () => {
  // GitHub's hits, in its own casing, for whichever of these a search names.
  const hits = ["example/app", "owner/name", "Owner/Name", "owner/name"];
  const { asked, run } = searching((named) => results(hits.filter((hit) => named.includes(hit.toLowerCase()))));
  const repos = ["example/app", "owner/name", "owner/quiet", ...Array.from({ length: 20 }, (_, index) => `owner/repository-with-a-long-name-${index}`)];
  const answer = await run((recent) => recent(of(repos)));
  assert.ok(answer);
  assert.deepEqual(answer.slice(0, 3), [{ repo: "example/app", opened: 1 }, { repo: "owner/name", opened: 3 }, { repo: "owner/quiet", opened: 0 }]);
  assert.ok(answer.slice(3).every(({ opened }) => opened === 0));
  // Several searches, each within GitHub's query limit, naming every repository once and nothing else.
  assert.ok(asked.length > 1 && asked.length <= RECENT_REQUESTS);
  assert.ok(asked.every((query) => query.length <= QUERY_CHARS && query.startsWith("is:pull-request created:>=")));
  assert.deepEqual(asked.flatMap((query) => [...query.matchAll(/repo:(\S+)/g)].map((match) => match[1])), repos);
});

test("a search cut short marks the repositories seen in it as active and the rest not counted, and a failed one counts none", async () => {
  const many = Array.from({ length: 100 }, () => "owner/busy");
  const { run } = searching((named) => (named.includes("owner/busy") ? results(many, { total: 140 }) : named.includes("owner/slow") ? results(["owner/slow"], { incomplete: true }) : { kind: "error", message: "GitHub answered 403", status: 403 }));
  const answer = await run((recent) => Effect.all([recent(of(["owner/busy", "owner/idle"])), recent(of(["owner/slow"])), recent(of(["owner/denied"]))]));
  assert.deepEqual(answer, [
    [{ repo: "owner/busy", opened: "some" }, { repo: "owner/idle", opened: null }],
    [{ repo: "owner/slow", opened: "some" }],
    [{ repo: "owner/denied", opened: null }],
  ]);
});

test("one ask makes at most 5 searches, and the repositories past them aren't counted", async () => {
  const { asked, run } = searching((named) => results(named));
  const repos = Array.from({ length: 200 }, (_, index) => `owner/name-${index}`);
  const answer = await run((recent) => recent(of(repos)));
  assert.ok(answer);
  assert.equal(asked.length, RECENT_REQUESTS);
  const counted = answer.filter(({ opened }) => opened === 1).length;
  assert.ok(counted > 0 && counted < repos.length);
  assert.ok(answer.slice(counted).every(({ opened }) => opened === null));
});

test("an answer stands for 10 minutes for the same repositories and sign-in", async () => {
  const { asked, tokens, run } = searching((named) => results(named));
  await run((recent) =>
    Effect.gen(function* () {
      yield* recent(of(["owner/name"]));
      yield* TestClock.adjust("9 minutes");
      yield* recent(of(["owner/name"]));
      assert.equal(asked.length, 1);
      yield* recent(of(["owner/name", "owner/new"]));
      assert.equal(asked.length, 2);
      // Signed in as someone else who sees the same repositories: their own search.
      yield* recent(of(["owner/name", "owner/new"], "another"));
      assert.deepEqual(tokens, ["token", "token", "another"]);
      yield* TestClock.adjust("10 minutes");
      yield* recent(of(["owner/name", "owner/new"]));
      assert.equal(asked.length, 4);
    }),
  );
});

test("asks interrupted mid-search make one search between them, and a later ask reads its answer", async () => {
  // Searches wait until `released`, then answer at once.
  let released = false;
  const waiting: Array<() => void> = [];
  const { asked, run } = searching((named) => (released ? results(named) : new Promise<GitHubReply>((resolve) => void waiting.push(() => resolve(results(named))))));
  const answer = await run((recent) =>
    Effect.gen(function* () {
      for (let tries = 0; tries < 20; tries += 1) {
        const asking = yield* Effect.forkChild(recent(of(["owner/name"])));
        yield* TestClock.adjust("10 millis");
        yield* Fiber.interrupt(asking);
      }
      released = true;
      for (const answer of waiting) answer();
      return yield* recent(of(["owner/name"]));
    }),
  );
  assert.equal(asked.length, 1);
  assert.deepEqual(answer, [{ repo: "owner/name", opened: 1 }]);
});

test("a search slower than 5 seconds is aborted and counts none until its answer goes stale", async () => {
  const { asked, signals, run } = searching(() => new Promise<GitHubReply>(() => {}));
  await run((recent) =>
    Effect.gen(function* () {
      const asking = yield* Effect.forkChild(recent(of(["owner/name"])));
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* Fiber.join(asking), null);
      assert.ok(signals[0]?.aborted);
      assert.deepEqual(yield* recent(of(["owner/name"])), [{ repo: "owner/name", opened: null }]);
      assert.equal(asked.length, 1);
    }),
  );
});

test("an ask answers null 5 seconds after it began, whether it waited on the list or on another search", async () => {
  const { run } = searching((named) => (named.includes("owner/stuck") ? new Promise<GitHubReply>(() => {}) : results(named)));
  await run((recent) =>
    Effect.gen(function* () {
      const slowList = yield* Effect.forkChild(recent(of(["owner/name"]).pipe(Effect.delay("3 seconds"))));
      const stuck = yield* Effect.forkChild(recent(of(["owner/stuck"])));
      yield* TestClock.adjust("1 second");
      // Queued behind owner/stuck's search, which holds the one search at a time until its own 5
      // seconds pass, and slow itself: 4 seconds waiting and 1 searching end this ask.
      const queued = yield* Effect.forkChild(recent(of(["owner/stuck", "owner/queued"])));
      yield* TestClock.adjust("4 seconds");
      assert.deepEqual([slowList.pollUnsafe(), stuck.pollUnsafe(), queued.pollUnsafe()], [Exit.succeed(null), Exit.succeed(null), undefined]);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(queued.pollUnsafe(), Exit.succeed(null));
    }),
  );
});
