import assert from "node:assert/strict";
import { test } from "node:test";
import { diffRanges, showsLine } from "./diffRanges.ts";

const DIFF = ["diff --git a/src/queue.ts b/src/queue.ts", "--- a/src/queue.ts", "+++ b/src/queue.ts", "@@ -1,6 +1,10 @@", " line", "@@ -40 +44 @@", "+one", "diff --git a/old.ts b/old.ts", "--- a/old.ts", "+++ /dev/null", "@@ -1,3 +0,0 @@"].join("\n");

test("a finding is drawn at its line only where the diff shows that line of its file", () => {
  const ranges = diffRanges(DIFF);
  assert.equal(showsLine(ranges, "src/queue.ts", 9), true);
  assert.equal(showsLine(ranges, "src/queue.ts", 11), false);
  assert.equal(showsLine(ranges, "src/queue.ts", 44), true);
  // A deleted file and a file the diff doesn't hold have no head lines to draw at.
  assert.equal(showsLine(ranges, "old.ts", 1), false);
  assert.equal(showsLine(ranges, "src/queuePage.ts", 22), false);
});
