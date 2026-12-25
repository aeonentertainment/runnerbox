import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewableDiff } from "../reviewableDiff.ts";
import { pathIn } from "./code.ts";
import { renamesOf, unitsOf } from "./units.ts";

const hunk = (start: number, lines: number) => `@@ -${start},1 +${start},${lines} @@\n${Array.from({ length: lines }, (_, index) => `+line ${start + index}`).join("\n")}\n`;
const changed = (path: string, body: string) => `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n${body}`;

test("only what the head has to read is a part, under git's exact path, each with only its own hunks", () => {
  const diff = [
    changed("src/copy(2).ts", `${hunk(10, 2)}${hunk(400, 2)}`),
    'diff --git "a/src/\\303\\251t\\303\\251.ts" "b/src/\\303\\251t\\303\\251.ts"\nindex 1111111..2222222 100644\n--- "a/src/\\303\\251t\\303\\251.ts"\n+++ "b/src/\\303\\251t\\303\\251.ts"\n' + hunk(1, 1),
    "diff --git a/src/old.ts b/src/old.ts\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/src/old.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone\n",
    "diff --git a/logo.png b/logo.png\nindex 1111111..2222222 100644\nBinary files a/logo.png and b/logo.png differ\n",
    "diff --git a/src/a.ts b/src/b.ts\nsimilarity index 100%\nrename from src/a.ts\nrename to src/b.ts\n",
    changed("pnpm-lock.yaml", hunk(1, 1)),
  ].join("");
  const units = unitsOf(reviewableDiff(diff).diff);
  assert.deepEqual(units.map((unit) => [unit.path, unit.from, unit.to]), [["src/copy(2).ts", 1, 52], ["src/copy(2).ts", 360, 442], ["src/été.ts", 1, 42]]);
  assert.ok(units[0]?.diff.includes("+line 10") && !units[0].diff.includes("+line 400"));
  // An earlier finding in a renamed file is looked for where it went.
  assert.deepEqual([...renamesOf(diff)], [["src/a.ts", "src/b.ts"]]);
});

test("a path a model writes is the changed file it names, whatever follows the name, and otherwise loses only a line number at its end", () => {
  const files = ["src/copy(2).ts", "src/queue.ts"];
  assert.equal(pathIn(files, "src/copy(2).ts"), "src/copy(2).ts");
  assert.equal(pathIn(files, "b/src/queue.ts:9"), "src/queue.ts");
  assert.equal(pathIn(files, "queue.ts#L9-L12"), "src/queue.ts");
  assert.equal(pathIn(files, "src/other.ts:3"), "src/other.ts");
  // A function's name where a line goes.
  assert.equal(pathIn(files, "src/queue.ts:label"), "src/queue.ts");
  assert.equal(pathIn(files, "queue.ts:label"), "src/queue.ts");
  // A tail several files share is the one being read, when it's one of them.
  const indexes = ["src/billing/index.ts", "src/index.ts"];
  assert.equal(pathIn(indexes, "index.ts:12"), "src/billing/index.ts");
  assert.equal(pathIn(indexes, "index.ts:12", "src/index.ts"), "src/index.ts");
});
