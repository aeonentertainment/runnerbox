import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewFinding } from "@runnerbox/contracts";
import { suggestedFix } from "./suggestedFix.ts";

const finding: ReviewFinding = { priority: "P1", title: "No label", path: "a.ts", startLine: 8, endLine: 10, body: "b", rule: null, code: [], replacement: "a\n  b\nc" };

test("a fix is suggested only on a comment over exactly its lines, at the commit reviewed", () => {
  assert.equal(suggestedFix(finding, { start_line: 8, line: 10 }), "```suggestion\na\n  b\nc\n```");
  // GitHub would put it in place of the one line the comment fell back to.
  assert.equal(suggestedFix(finding, { line: 10 }), null);
  assert.equal(suggestedFix(finding, { start_line: 9, line: 10 }), null);
  assert.equal(suggestedFix({ ...finding, startLine: 3, endLine: 3 }, { line: 3 }), "```suggestion\na\n  b\nc\n```");
  // Lines given the wrong way round say nothing certain about what to replace.
  assert.equal(suggestedFix({ ...finding, startLine: 10, endLine: 8 }, { start_line: 8, line: 10 }), null);
  // Carried from an earlier review, its lines are that review's commit's.
  assert.equal(suggestedFix({ ...finding, commit: "c".repeat(40) }, { start_line: 8, line: 10 }), null);
  const { replacement: _, ...without } = finding;
  assert.equal(suggestedFix(without, { start_line: 8, line: 10 }), null);
});

test("a suggested fix is the code as it is, fenced so nothing in it closes the fence, and never one with characters that don't show", () => {
  const at = { start_line: 8, line: 10 } as const;
  const code = "const a = `x`;\n// ```` and ```suggestion\n```\nz";
  assert.equal(suggestedFix({ ...finding, replacement: code }, at), `\`\`\`\`\`suggestion\n${code}\n\`\`\`\`\``);
  assert.equal(suggestedFix({ ...finding, replacement: `a${"`".repeat(100)}` }, at), null);
  assert.equal(suggestedFix({ ...finding, replacement: "const admin = false;\u202e // ;eurt = nimda" }, at), null);
  assert.equal(suggestedFix({ ...finding, replacement: "a\u200bb" }, at), null);
});
