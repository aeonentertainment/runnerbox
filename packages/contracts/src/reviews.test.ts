import assert from "node:assert/strict";
import { test } from "node:test";
import * as Schema from "effect/Schema";
import { ReviewError } from "./reviews.ts";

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
