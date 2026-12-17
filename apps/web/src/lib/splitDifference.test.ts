import assert from "node:assert/strict";
import { test } from "node:test";
import { splitDifference } from "./splitDifference.ts";

test("two values are split only where they differ", () => {
  assert.deepEqual(splitDifference("19.13", "19.12"), [["19.1", "3", ""], ["19.1", "2", ""]]);
  assert.deepEqual(splitDifference("[ 1, 3, 5 ]", "[ 1, 2, 5 ]"), [["[ 1, ", "3", ", 5 ]"], ["[ 1, ", "2", ", 5 ]"]]);
  // One holds the other: nothing is counted as shared twice.
  assert.deepEqual(splitDifference("aa", "aaa"), [["aa", "", ""], ["aa", "a", ""]]);
  assert.deepEqual(splitDifference("true", "false"), [["", "tru", "e"], ["", "fals", "e"]]);
});
