import assert from "node:assert/strict";
import { test } from "node:test";
import { plainReplacement } from "./plainReplacement.ts";

test("replacement lines are kept only when a reader sees all they'd copy", () => {
  assert.equal(plainReplacement("\treturn job.runner ?? \"none\";\r\n}\n"), "\treturn job.runner ?? \"none\";\n}");
  // A bidirectional override, a zero-width space, an escape and a blank letter each hide or reorder code.
  for (const hidden of ["\u202e", "\u200b", "\u001b[8m", "\u3164"]) assert.equal(plainReplacement(`run(${hidden});`), undefined);
  assert.equal(plainReplacement("  \n"), undefined);
  assert.equal(plainReplacement("x;\n".repeat(21)), undefined);
  assert.equal(plainReplacement(null), undefined);
});
