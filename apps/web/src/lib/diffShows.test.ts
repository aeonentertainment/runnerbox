import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePatchFiles } from "@pierre/diffs";
import { diffShows } from "./diffShows.ts";

const DIFF = [
  "diff --git a/src/queue.ts b/src/queue.ts",
  "--- a/src/queue.ts",
  "+++ b/src/queue.ts",
  "@@ -1,2 +1,3 @@",
  " one",
  "+++ new",
  " two",
  'diff --git "a/caf\\303\\251 x.ts" "b/caf\\303\\251 x.ts"',
  '--- "a/caf\\303\\251 x.ts"',
  '+++ "b/caf\\303\\251 x.ts"',
  "@@ -5 +5,2 @@",
  " a",
  "+b",
  "diff --git a/with space.ts b/with space.ts",
  "--- a/with space.ts",
  "+++ b/with space.ts",
  "@@ -1 +1 @@",
  "-x",
  "+y",
  "",
].join("\n");

test("a finding is placed on any line the diff draws, whatever the line or path holds", () => {
  const files = parsePatchFiles(DIFF).flatMap((patch) => patch.files);
  // An added line that reads like a file header is still a line of src/queue.ts.
  assert.equal(diffShows(files, "src/queue.ts", 3), true);
  assert.equal(diffShows(files, "src/queue.ts", 4), false);
  assert.equal(diffShows(files, "café x.ts", 6), true);
  assert.equal(diffShows(files, "with space.ts", 1), true);
  assert.equal(diffShows(files, "new", 1), false);
});
