import assert from "node:assert/strict";
import { test } from "node:test";
import { changedPaths } from "./diffPaths.ts";

// As git writes them: a path it quotes, a rename with no hunk, and a deleted path holding a space,
// whose `---` line git ends with a tab.
const DIFF = [
  'diff --git "a/lib/na\\303\\257ve.ts" "b/lib/na\\303\\257ve.ts"',
  "index 7898192..88c5bcc 100644",
  '--- "a/lib/na\\303\\257ve.ts"',
  '+++ "b/lib/na\\303\\257ve.ts"',
  "@@ -1 +1,4 @@",
  " a",
  "+++ b/../x",
  "--- a/src/elsewhere/y.ts",
  `+++ b/${"a/".repeat(1500)}x`,
  "diff --git a/old.ts b/new.ts",
  "similarity index 100%",
  "rename from old.ts",
  "rename to new.ts",
  "diff --git a/sp ace/f g.ts b/sp ace/f g.ts",
  "deleted file mode 100644",
  "index 6178079..0000000",
  "--- a/sp ace/f g.ts\t",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-b",
  "",
].join("\n");

test("a diff's changed paths come from git's header lines only, quoted ones decoded, and never from a hunk's text", () => {
  assert.deepEqual(changedPaths(DIFF), ["lib/naïve.ts", "old.ts", "new.ts", "sp ace/f g.ts"]);
});
