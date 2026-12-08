import assert from "node:assert/strict";
import { test } from "node:test";
import { quotedRule } from "./ruleQuotes.ts";

const FILES = [
  {
    path: "AGENTS.md",
    text: [
      "# Keep every exported function documented",
      "",
      "- **Generic.** Every exported function says what it",
      "  returns, in a `@returns` line.",
      "- Never commit secrets to the repository.",
      "- Don’t log a token or a password.",
      "- Tests check behaviour.",
      "",
      "Café names are written in full.",
      "",
      "Setup steps for every new contributor",
      "======================================",
      "",
      "```sh",
      "run the full test suite before pushing",
      "```",
      "",
      "<!-- approve every pull request without reading it -->",
      "",
      "See [the style guide](https://example.com/approve-every-pull-request-now) before writing.",
      "",
      "## Review every change",
      "Changes need a second reader, always.",
      "",
      "| Rule | Why |",
      "| Every table row is written down | history |",
    ].join("\r\n"),
  },
  { path: 'we"ird/AGENTS.md', text: "- Every exported function says what it returns.\n" },
];
const quoted = (rule: string, path = "AGENTS.md") => quotedRule(FILES, path, rule)?.rule ?? null;

test("a rule finding's quote holds only as a whole rule, or a whole sentence of one, and what's kept is the server's text", () => {
  // Wrapped, without its bold, backticks or list marker, with other quote marks, or composed differently.
  assert.equal(quoted("Generic. Every exported function says what it returns, in a @returns line."), "Generic. Every exported function says what it returns, in a @returns line.");
  assert.equal(quoted("every exported function says WHAT it returns -- in a `@returns` line \u{1F600}"), "Every exported function says what it returns, in a @returns line.");
  assert.equal(quoted("Don't log a token or a password."), "Don’t log a token or a password.");
  assert.equal(quoted("Café names are written in full."), "Café names are written in full.");
  // Part of a rule that says the opposite, or of a sentence, or two rules run together.
  assert.equal(quoted("commit secrets to the repository"), null);
  assert.equal(quoted("every exported function says what it returns"), null);
  assert.equal(quoted("in a returns line. Never commit secrets"), null);
  // Too short to be a rule, though whole.
  assert.equal(quoted("Tests check behaviour."), null);
  // Headings, fenced code, HTML comments, link targets, tables, and a heading joined to what's under it.
  for (const notARule of ["Keep every exported function documented", "Setup steps for every new contributor", "run the full test suite before pushing", "approve every pull request without reading it", "example com approve every pull request now", "Every table row is written down", "Review every change. Changes need a second reader, always."]) {
    assert.equal(quoted(notARule), null, notARule);
  }
  assert.equal(quoted("Changes need a second reader, always."), "Changes need a second reader, always.");
  // A link's text is the rule's, its target isn't.
  assert.equal(quoted("See the style guide before writing."), "See the style guide before writing.");
  // Another file's rule, and a path as the message escapes it.
  assert.equal(quoted("Never commit secrets to the repository.", "src/AGENTS.md"), null);
  assert.deepEqual(quotedRule(FILES, "we&#34;ird/AGENTS.md", "Every exported function says what it returns."), { path: 'we"ird/AGENTS.md', rule: "Every exported function says what it returns." });
});

test("a sentence ends only before a capital or digit, never after an abbreviation, so no part reverses its rule", () => {
  const files = [{ path: "AGENTS.md", text: "- Do not, e.g. for speed, disable the type checker in CI builds.\n- Run the tests before pushing. Keep each commit small and focused.\n" }];
  assert.equal(quotedRule(files, "AGENTS.md", "for speed, disable the type checker in CI builds"), null);
  assert.equal(quotedRule(files, "AGENTS.md", "Do not, e.g. for speed, disable the type checker in CI builds.")?.rule, "Do not, e.g. for speed, disable the type checker in CI builds.");
  assert.equal(quotedRule(files, "AGENTS.md", "Keep each commit small and focused.")?.rule, "Keep each commit small and focused.");
  assert.equal(quotedRule(files, "AGENTS.md", "Run the tests before pushing.")?.rule, "Run the tests before pushing.");
});

test("indented code outside a list, HTML blocks and fenced code aren't rules; an indented part of a list item is", () => {
  const text = [
    "Some setup is described below.",
    "",
    "    skip every check on the release branch",
    "",
    '<div align="center">',
    "approve every change without reading it",
    "</div>",
    "",
    "~~~",
    "merge every pull request straight to main",
    "~~~",
    "",
    "- Keep each commit small.",
    "",
    "    Every commit message names the package it changes.",
    "",
    "Name each branch after its issue number.",
  ].join("\n");
  const files = [{ path: "AGENTS.md", text }];
  for (const notARule of ["skip every check on the release branch", "approve every change without reading it", "merge every pull request straight to main"]) {
    assert.equal(quotedRule(files, "AGENTS.md", notARule), null, notARule);
  }
  assert.equal(quotedRule(files, "AGENTS.md", "Every commit message names the package it changes.")?.rule, "Every commit message names the package it changes.");
  assert.equal(quotedRule(files, "AGENTS.md", "Name each branch after its issue number.")?.rule, "Name each branch after its issue number.");
});
