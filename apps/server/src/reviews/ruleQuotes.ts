import type { RuleFile } from "./ruleFiles.ts";

// Whether a rule finding's quote is a rule the server read at the base, so a rule finding never
// stands on a rule the reviewer made up, read at the head, or stitched together from two.

// A shorter quote would be a phrase almost any file holds.
const MIN_WORDS = 4;
const MIN_LETTERS = 20;
// A line that starts a rule of its own, rather than carrying on the one before: a list item, a
// heading or a table row.
const STARTS_RULE = /^\s*(?:[-*+]\s|\d+[.)]\s|#|\|)/;

// A rule file's rules: each paragraph, with each list item, heading or table row in it its own
// rule, and its wrapped lines joined.
export function rulesIn(text: string) {
  const rules: string[][] = [];
  let current: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") {
      current = null;
      continue;
    }
    if (current === null || STARTS_RULE.test(line)) {
      current = [];
      rules.push(current);
    }
    current.push(line);
  }
  return rules.map((lines) => lines.join("\n"));
}

// Its words in one form, so a rule quoted without its list marker, backticks, bold or line breaks,
// or with other quote marks, still reads the same.
const words = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "");

// Whether `rule` is quoted, as whole words, from one rule of the rule file at `path` in `files`.
export function quotes(files: ReadonlyArray<RuleFile>, path: string, rule: string) {
  const quoted = words(rule);
  if (quoted.length < MIN_WORDS || quoted.join("").length < MIN_LETTERS) return false;
  const needle = ` ${quoted.join(" ")} `;
  return files.some((file) => file.path === path && rulesIn(file.text).some((one) => ` ${words(one).join(" ")} `.includes(needle)));
}
