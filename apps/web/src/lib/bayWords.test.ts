import assert from "node:assert/strict";
import { test } from "node:test";
import { bayWords } from "./bayWords.ts";

test("a long state word shows only on a regular bay wider than a phone", () => {
  assert.deepEqual(bayWords("stepped_aside", "regular"), { phone: "aside", wider: "stepped aside" });
  assert.deepEqual(bayWords("stepped_aside", "compact"), { phone: "aside", wider: "aside" });
  assert.deepEqual(bayWords("maybe_running", "regular"), { phone: "busy?", wider: "ready or busy" });
  assert.deepEqual(bayWords("maybe_running", "compact"), { phone: "busy?", wider: "busy?" });
  assert.deepEqual(bayWords("retrying", "regular"), { phone: "failing", wider: "failing to start" });
  assert.deepEqual(bayWords("retrying", "compact"), { phone: "failing", wider: "failing" });
});

test("a short state word is the same at every size", () => {
  for (const state of ["running", "ready", "starting", "stopped", "last_seen"] as const) {
    const { phone } = bayWords(state, "regular");
    assert.deepEqual(bayWords(state, "regular"), { phone, wider: phone });
    assert.deepEqual(bayWords(state, "compact"), { phone, wider: phone });
  }
});
