import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

// Every place the reviews code sends something to GitHub that others can read, by file and the API
// path it writes to. A review's words reach GitHub only through postComments, which asks
// ReviewLinks.allowedNow first, so what it read in a linked repository that isn't public is posted
// only while the rule still holds. A new path that posts, such as a suggestion or a reply, fails this
// test until it's listed here, and goes through that same check.
const POSTS = [
  "ReviewRuns.ts POST repos/${repo}/pulls/${number}/reviews",
  "ReviewRuns.ts POST repos/${repo}/issues/${number}/comments",
  "ReviewRuns.ts PATCH repos/${repo}/issues/comments/${earlier.id}",
  // A status's words are the server's own (pullStatus.ts), counts and fixed phrases, never the
  // reviewer's, so it needs no check.
  "ReviewStatus.ts POST repos/${repo}/statuses/${sha}",
  // An answer to a reply carries a turn's words about a finding, so it asks allowedNow for what the
  // finding rests on first (checked below).
  "ReviewAnswers.ts POST repos/${reply.repo}/pulls/${reply.number}/comments/${reply.inReplyTo}/replies",
  // An eyes reaction is fixed, never a review's words.
  'ReviewReplies.ts POST repos/${repo}/pulls/comments/${comment.slice("review:".length)}/reactions',
];

const root = join(import.meta.dirname, "..");
const sources = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [join(dir, entry.name)] : []));

test("every path that posts to GitHub is known, and the ones carrying a review's words ask allowedNow first", () => {
  const found = sources(root).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/githubRequest\([^,]+,\s*"(POST|PATCH|PUT)",\s*`([^`]+)`/g)].map((match) => `${relative(root, file)} ${match[1]} ${match[2]}`),
  );
  assert.deepEqual(found.toSorted(), POSTS.toSorted());

  const runs = readFileSync(join(root, "ReviewRuns.ts"), "utf8");
  const postComments = runs.slice(runs.indexOf("const postComments = Effect.fn("), runs.indexOf("const post = Effect.fn("));
  assert.ok(postComments.indexOf("links.allowedNow(") >= 0 && postComments.indexOf("links.allowedNow(") < postComments.indexOf("githubRequest("), "postComments asks first");
  // The lines' comments are posted from postComments alone, after its check.
  assert.equal(runs.split("postInline(").length - 1, 1, "postInline is called once");
  assert.ok(postComments.includes("postInline("));
  // An answer is posted only after the check.
  const answers = readFileSync(join(root, "ReviewAnswers.ts"), "utf8");
  assert.ok(answers.indexOf("links.allowedNow(") >= 0 && answers.indexOf("links.allowedNow(") < answers.indexOf('"POST"'), "an answer asks first");
  // And the earlier findings a later reviewer is given come through openBefore, which asks too.
  const openBefore = runs.slice(runs.indexOf("const openBefore = "), runs.indexOf("const work = "));
  assert.ok(openBefore.includes("links.allowedNow("));
});
