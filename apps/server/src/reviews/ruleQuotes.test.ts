import assert from "node:assert/strict";
import { test } from "node:test";
import { quotes } from "./ruleQuotes.ts";

const FILES = [
  {
    path: "AGENTS.md",
    text: [
      "# example",
      "",
      "- **Generic.** Every exported function says what it",
      "  returns, in a `@returns` line.",
      "- Tests check behaviour someone relies on.",
      "- Don\u2019t log a token or a password.",
      "",
      "Cafe\u0301 names are written in full.",
    ].join("\n"),
  },
];
const quoted = (rule: string) => quotes(FILES, "AGENTS.md", rule);

test("a rule finding's quote holds only when it's whole words from one rule of the file it names", () => {
  // Wrapped, without its bold, backticks or list marker, with other quote marks, or composed differently: still the rule.
  assert.ok(quoted("Generic. Every exported function says what it returns, in a @returns line."));
  assert.ok(quoted("every exported function says what it returns"));
  assert.ok(quoted("Don't log a token or a password."));
  assert.ok(quoted("Caf\u00e9 names are written in full."));
  // Part of a word, the end of one rule run into the next, too short to be a rule, or from another file.
  assert.equal(quoted("very exported function says what it returns"), false);
  assert.equal(quoted("in a returns line. Tests check behaviour"), false);
  assert.equal(quoted("says what it"), false);
  assert.equal(quoted("Tests check behaviour."), false);
  assert.equal(quotes(FILES, "src/AGENTS.md", "Every exported function says what it returns"), false);
});
