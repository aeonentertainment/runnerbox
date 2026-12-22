import assert from "node:assert/strict";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import { type MergedPullRequest, ReviewError, ReviewsView } from "./reviews.ts";

const decode = Schema.decodeUnknownSync(ReviewError);

test("a review error carries the server's words, so a client that doesn't know its reason still reads it and shows them", () => {
  const sent = Schema.encodeSync(ReviewError)(new ReviewError({ reason: "memory_full" }));
  assert.deepEqual(sent, { _tag: "ReviewError", reason: "memory_full", said: "That repository already has as many rules as it can keep. Remove one first." });

  // A reason from a newer server.
  const newer = decode({ _tag: "ReviewError", reason: "a_reason_added_later", said: "Words only the newer server knows." });
  assert.ok(newer instanceof ReviewError);
  assert.deepEqual([newer.reason, newer.message], ["a_reason_added_later", "Words only the newer server knows."]);
  // A server older than `said` sends the reason alone: a known one reads this build's words.
  assert.equal(decode({ _tag: "ReviewError", reason: "memory_full" }).message, "That repository already has as many rules as it can keep. Remove one first.");
  assert.equal(decode({ _tag: "ReviewError", reason: "a_reason_added_later" }).message, "The server refused the request (a_reason_added_later).");
});

test("merged pull requests in the view reach a newer client, and an older client or server still reads it", () => {
  const view = { app: null, repos: [], pulls: [], problem: null, checkedAt: null, canConfigure: false };
  const merged: MergedPullRequest = { repo: "owner/name", number: 5, title: "Change 5", author: "someone", branch: "fix/5", base: "main", headSha: "5".repeat(40), openedAt: "2026-12-01T10:00:00Z", mergedAt: "2026-12-02T10:00:00Z", ended: true };
  const sent = Schema.encodeSync(ReviewsView)({ ...view, merged: [merged] });
  // A client from before merged pull requests: the view as its schema had it.
  const { merged: _merged, ...older } = ReviewsView.fields;
  assert.deepEqual(Schema.decodeUnknownSync(Schema.Struct(older))(sent), view);
  assert.deepEqual(Schema.decodeUnknownSync(ReviewsView)(sent).merged, [merged]);
  // A server from before them leaves the key out.
  assert.equal(Schema.decodeUnknownSync(ReviewsView)(view).merged, undefined);
});
