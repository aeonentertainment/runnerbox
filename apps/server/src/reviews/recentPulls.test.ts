import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import type { GitHubReply } from "../github/githubRequest.ts";
import { makeRecentPulls, QUERY_CHARS, RECENT_REQUESTS } from "./recentPulls.ts";

const results = (repos: ReadonlyArray<string>, options: { total?: number; incomplete?: boolean } = {}): GitHubReply => ({
  kind: "ok",
  body: { total_count: options.total ?? repos.length, incomplete_results: options.incomplete ?? false, items: repos.map((repo) => ({ repository_url: `https://api.example/repos/${repo}` })) },
});

// A search that answers each query by the repositories it names, kept in `asked`, on a test clock.
const searching = (answer: (named: ReadonlyArray<string>) => GitHubReply | Promise<GitHubReply>) => {
  const asked: string[] = [];
  const ask = async (path: string) => {
    const query = new URL(path, "https://api.example/").searchParams.get("q") ?? "";
    asked.push(query);
    return answer([...query.matchAll(/repo:(\S+)/g)].flatMap((match) => (match[1] === undefined ? [] : [match[1]])));
  };
  const run = <A>(use: (recent: Effect.Success<ReturnType<typeof makeRecentPulls>>) => Effect.Effect<A>) => Effect.runPromise(Effect.flatMap(makeRecentPulls(ask), use).pipe(Effect.provide(TestClock.layer())));
  return { asked, run };
};

test("only the repositories asked about are searched, by pull requests opened in 30 days, and each in a search read whole gets its count", async () => {
  // GitHub's hits, in its own casing, for whichever of these a search names.
  const hits = ["example/app", "owner/name", "Owner/Name", "owner/name"];
  const { asked, run } = searching((named) => results(hits.filter((hit) => named.includes(hit.toLowerCase()))));
  const repos = ["example/app", "owner/name", "owner/quiet", ...Array.from({ length: 20 }, (_, index) => `owner/repository-with-a-long-name-${index}`)];
  const answer = await run((recent) => recent(repos, "token"));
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
  const answer = await run((recent) => Effect.all([recent(["owner/busy", "owner/idle"], "token"), recent(["owner/slow"], "token"), recent(["owner/denied"], "token")]));
  assert.deepEqual(answer, [
    [{ repo: "owner/busy", opened: "some" }, { repo: "owner/idle", opened: null }],
    [{ repo: "owner/slow", opened: "some" }],
    [{ repo: "owner/denied", opened: null }],
  ]);
});

test("one ask makes at most 5 searches, and the repositories past them aren't counted", async () => {
  const { asked, run } = searching((named) => results(named));
  const repos = Array.from({ length: 200 }, (_, index) => `owner/name-${index}`);
  const answer = await run((recent) => recent(repos, "token"));
  assert.equal(asked.length, RECENT_REQUESTS);
  const counted = answer.filter(({ opened }) => opened === 1).length;
  assert.ok(counted > 0 && counted < repos.length);
  assert.ok(answer.slice(counted).every(({ opened }) => opened === null));
});

test("an answer stands for 10 minutes for the same repositories, and an ask slower than 5 seconds counts none", async () => {
  const fast = searching((named) => results(named));
  await fast.run((recent) =>
    Effect.gen(function* () {
      yield* recent(["owner/name"], "token");
      yield* TestClock.adjust("9 minutes");
      yield* recent(["owner/name"], "token");
      assert.equal(fast.asked.length, 1);
      yield* recent(["owner/name", "owner/new"], "token");
      assert.equal(fast.asked.length, 2);
      yield* TestClock.adjust("10 minutes");
      yield* recent(["owner/name", "owner/new"], "token");
      assert.equal(fast.asked.length, 3);
    }),
  );

  const slow = searching(() => new Promise<GitHubReply>(() => {}));
  const answer = await slow.run((recent) =>
    Effect.gen(function* () {
      const asking = yield* Effect.forkChild(recent(["owner/name"], "token"));
      yield* TestClock.adjust("5 seconds");
      return yield* Fiber.join(asking);
    }),
  );
  assert.deepEqual(answer, [{ repo: "owner/name", opened: null }]);
});
