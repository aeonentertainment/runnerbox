import assert from "node:assert/strict";
import { test } from "node:test";
import { afterTry, dueNow, EVERY_PASS_MS, HOURLY_MS } from "./githubWait.ts";

const MINUTE = 60_000;

test("a comment waiting on GitHub is tried on every pass for half an hour, then once an hour", () => {
  let tried = afterTry(undefined, "r", "links", 0);
  for (let now = MINUTE; now < EVERY_PASS_MS; now += MINUTE) {
    assert.ok(dueNow(tried, "r", "links", now), `at ${now / MINUTE} minutes`);
    tried = afterTry(tried, "r", "links", now);
  }
  const last = tried.at;
  assert.ok(!dueNow(tried, "r", "links", EVERY_PASS_MS + MINUTE));
  assert.ok(!dueNow(tried, "r", "links", last + HOURLY_MS - MINUTE));
  assert.ok(dueNow(tried, "r", "links", last + HOURLY_MS));
  assert.equal(afterTry(tried, "r", "links", last + HOURLY_MS).since, 0, "still the same wait");
});

test("a change to the repository's links, or a newer review, is tried at once and starts the count again", () => {
  const late = EVERY_PASS_MS + 2 * MINUTE;
  const tried = afterTry(afterTry(undefined, "r", "links", 0), "r", "links", late - MINUTE);
  assert.ok(!dueNow(tried, "r", "links", late));
  assert.ok(dueNow(tried, "r", "unlinked", late));
  assert.ok(dueNow(tried, "newer", "links", late));
  assert.equal(afterTry(tried, "r", "unlinked", late).since, late);
});
