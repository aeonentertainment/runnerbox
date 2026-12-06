import assert from "node:assert/strict";
import { test } from "node:test";
import { repoGroups } from "./repoGroups.ts";

test("repositories are grouped by the account that owns them, each in name order", () => {
  const repos = ["zeta/app", "owner/web", "other/docs", "owner/api"].map((repo) => ({ repo, review: false }));
  assert.deepEqual(
    repoGroups(repos).map(({ owner, repos: inGroup }) => [owner, inGroup.map(({ repo }) => repo)]),
    [
      ["other", ["other/docs"]],
      ["owner", ["owner/api", "owner/web"]],
      ["zeta", ["zeta/app"]],
    ],
  );
});
