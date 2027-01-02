import assert from "node:assert/strict";
import { test } from "node:test";
import { oneLine, pullToReview } from "./pullRequests.ts";

const sha = (digit: string) => digit.repeat(40);
const reply = (body: string) => ({ number: 7, title: "A title", body, state: "open", user: { login: "someone" }, head: { ref: "fix", sha: sha("a") }, base: { ref: "main", sha: sha("b") }, additions: 1, deletions: 0, changed_files: 1, created_at: "2020-01-01T00:00:00Z", updated_at: "2020-01-01T00:00:00Z" });

test("a description or a line cut where a character takes two code units keeps no half of it", () => {
  assert.equal(pullToReview("owner/name", reply(`${"x".repeat(7_999)}😀`))?.description.isWellFormed(), true);
  assert.equal(oneLine(`${"x".repeat(8)}😀 more`, 10).isWellFormed(), true);
});
