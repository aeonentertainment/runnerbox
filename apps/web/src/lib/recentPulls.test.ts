import assert from "node:assert/strict";
import { test } from "node:test";
import { busiestFirst, recentlyActive, recentWords } from "./recentPulls.ts";

const repos = [
  { repo: "owner/a", review: false },
  { repo: "owner/b", review: false, pullsIn30Days: 3 },
  { repo: "owner/c", review: false, pullsIn30Days: 0 },
  { repo: "owner/d", review: false, pullsIn30Days: 12 },
];

test("the repositories with pull requests in the last 30 days come ticked, busiest first, and the rest follow in their order", () => {
  assert.deepEqual([...recentlyActive(repos)], ["owner/b", "owner/d"]);
  assert.deepEqual(
    busiestFirst(repos).map(({ repo }) => repo),
    ["owner/d", "owner/b", "owner/a", "owner/c"],
  );
  assert.deepEqual(repos.map(recentWords), [null, "3 pull requests in 30 days", null, "12 pull requests in 30 days"]);
});

test("a server that couldn't count ticks nothing", () => {
  assert.equal(recentlyActive(repos.map(({ repo, review }) => ({ repo, review }))).size, 0);
});
