import assert from "node:assert/strict";
import { test } from "node:test";
import { firstVisitPick, notCountedWords } from "./recentPulls.ts";

const repos = ["owner/a", "owner/b", "owner/c", "owner/d", "owner/e", "owner/f", "example/app"].map((repo) => ({ repo, review: false }));

test("the dialog opens with the active repositories ticked and first in their account, busiest first, then the rest by name", () => {
  const pick = firstVisitPick(repos, [
    { repo: "owner/a", opened: 0 },
    { repo: "owner/b", opened: 3 },
    { repo: "owner/c", opened: null },
    { repo: "owner/d", opened: 12 },
    { repo: "owner/e", opened: "some" },
    { repo: "owner/f", opened: 0 },
  ]);
  assert.deepEqual(
    pick.groups.map(({ owner, rows }) => [owner, rows.map(({ repo }) => repo)]),
    [
      ["example", ["example/app"]],
      ["owner", ["owner/d", "owner/b", "owner/e", "owner/a", "owner/c", "owner/f"]],
    ],
  );
  assert.deepEqual([...pick.ticked], ["owner/d", "owner/b", "owner/e"]);
  // example/app wasn't asked about, as for a Connect session's unapproved account, so it isn't called uncounted.
  assert.equal(notCountedWords(pick), "Not counted: owner/c.");
});

test("with no answer the dialog ticks nothing, keeps name order and says nothing was counted", () => {
  const pick = firstVisitPick(repos, null);
  assert.equal(pick.ticked.size, 0);
  assert.deepEqual(pick.groups.flatMap(({ rows }) => rows.map(({ repo }) => repo)), ["example/app", "owner/a", "owner/b", "owner/c", "owner/d", "owner/e", "owner/f"]);
  assert.equal(notCountedWords(pick), "Pull requests weren't counted.");
});
