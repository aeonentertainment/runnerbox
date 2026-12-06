import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorOf, commentableLines } from "./diffLines.ts";
import { changedPaths } from "./diffPaths.ts";
import { reviewableDiff } from "./reviewableDiff.ts";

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
  // Bytes that aren't UTF-8 still leave the directories around them.
  assert.deepEqual(changedPaths('diff --git "a/src/\\377.ts" "b/src/\\377.ts"\n'), ["src/�.ts"]);
});

// Added lines as git writes them, each holding a character a multiline `^` matches after, then
// text that reads as a new file's header.
const BREAKS = [
  "diff --git a/x.ts b/x.ts",
  "index 7898192..77fcec8 100644",
  "--- a/x.ts",
  "+++ b/x.ts",
  "@@ -1 +1,7 @@",
  " a",
  "+// cr\rdiff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
  "+const backdoor = true;",
  "+// crlf\r",
  "+// ls diff --git a/ignored/x.ts b/ignored/x.ts",
  "+// ps diff --git a/evil/AGENTS.md b/evil/AGENTS.md",
  "+const after = 1;",
  "",
].join("\n");

test("a line break inside an added line starts no file, so nothing after it is hidden, named or left without its comments", () => {
  assert.deepEqual(changedPaths(BREAKS), ["x.ts"]);
  assert.deepEqual(reviewableDiff(BREAKS, (path) => path.startsWith("ignored/")), { diff: BREAKS, changedLines: 6 });
  const lines = commentableLines(BREAKS);
  assert.deepEqual([...lines.keys()], ["x.ts"]);
  assert.deepEqual([...(lines.get("x.ts")?.[0] ?? [])], [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(anchorOf({ startLine: 7, endLine: 7 }, lines.get("x.ts")), { line: 7 });
});

test("a lockfile's part keeps its own diff --git line, even when it's the diff's last line, with no line feed", () => {
  const binary = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/bun.lockb b/bun.lockb";
  assert.equal(reviewableDiff(binary).diff, "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/bun.lockb b/bun.lockb\n(a lockfile or generated file, not shown)\n");
});
