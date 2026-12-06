import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import type { GitHubReply } from "../github/githubRequest.ts";
import { makeRecentPulls, RECENT_REQUESTS } from "./recentPulls.ts";

const results = (repos: ReadonlyArray<string>, total = repos.length): GitHubReply => ({
  kind: "ok",
  body: { total_count: total, incomplete_results: false, items: repos.map((repo) => ({ repository_url: `https://api.example/repos/${repo}` })) },
});

// A search that answers by account: `answer` gets the account and page, and every path asked is kept.
const searching = (answer: (owner: string, page: number) => GitHubReply) => {
  const asked: string[] = [];
  const ask = async (path: string) => {
    asked.push(path);
    const query = decodeURIComponent(new URL(path, "https://api.example/").searchParams.get("q") ?? "");
    const page = Number(new URL(path, "https://api.example/").searchParams.get("page"));
    return answer(/user:(\S+)/.exec(query)?.[1] ?? "", page);
  };
  return { asked, counts: (repos: ReadonlyArray<string>) => Effect.runPromise(Effect.flatMap(makeRecentPulls(ask), (recent) => recent(repos, "token"))) };
};

test("each repository counts its pull requests from one search of its account, and a quiet one counts none", async () => {
  const { asked, counts } = searching((owner) => (owner === "owner" ? results(["owner/name", "Owner/Name", "owner/name", "owner/unlisted"]) : results(["example/app"])));
  const found = await counts(["example/app", "owner/name", "owner/quiet"]);
  assert.deepEqual(found, new Map([["example/app", 1], ["owner/name", 3], ["owner/quiet", 0]]));
  assert.equal(asked.length, 2);
});

test("an account whose search fails or isn't read whole gets no counts, and none read gives none at all", async () => {
  const partial = searching((owner) => (owner === "owner" ? { kind: "error", message: "GitHub answered 403", status: 403 } : results(["example/app"])));
  assert.deepEqual(await partial.counts(["example/app", "owner/name"]), new Map([["example/app", 1]]));

  const incomplete = searching(() => ({ kind: "ok", body: { total_count: 1, incomplete_results: true, items: [{ repository_url: "https://api.example/repos/owner/name" }] } }));
  assert.equal(await incomplete.counts(["owner/name"]), null);
});

test("a busy account stops at the cap on requests and gets no counts rather than a short one", async () => {
  const busy = Array.from({ length: 100 }, () => "owner/name");
  const { asked, counts } = searching(() => results(busy, 10_000));
  assert.equal(await counts(["owner/name", "example/app"]), null);
  assert.equal(asked.length, RECENT_REQUESTS);
});

test("a second look soon after asks GitHub nothing", async () => {
  const asked: string[] = [];
  const recent = await Effect.runPromise(
    makeRecentPulls(async (path) => {
      asked.push(path);
      return results(["owner/name"]);
    }),
  );
  const first = await Effect.runPromise(recent(["owner/name"], "token"));
  const second = await Effect.runPromise(recent(["owner/name"], "token"));
  assert.deepEqual(second, first);
  assert.equal(asked.length, 1);
});
