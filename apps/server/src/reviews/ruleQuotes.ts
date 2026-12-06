import type { RuleFile } from "./ruleFiles.ts";
import { asAttribute } from "./reviewPrompt.ts";

// Whether a rule finding's quote is a rule the server read at the base, so a rule finding never
// stands on a rule the reviewer made up, read at the head, stitched together from two, or cut down
// to a part that says something else. What's posted is the server's own text of the rule.

// A shorter rule would be a phrase almost any file holds.
const MIN_WORDS = 4;
const MIN_LETTERS = 20;

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const UNDERLINE = /^ {0,3}(?:=+|-+)\s*$/;
const BREAK = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:\s/;

// A rule as a reader sees it: one line, without its list marker, bold, backticks, link targets or
// autolinks.
const shown = (lines: ReadonlyArray<string>) =>
  lines
    .join(" ")
    .replace(LIST_ITEM, "")
    .replace(/!?\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1")
    .replace(/<[a-z][a-z0-9+.-]*:[^>\s]*>/gi, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

// A rule file's rules: each list item and each paragraph, with its wrapped lines joined. Headings,
// fenced code, HTML comments, tables and link definitions aren't rules, and a link's target isn't
// part of one.
export function rulesIn(text: string) {
  const rules: Array<{ readonly item: boolean; readonly lines: string[] }> = [];
  let current: { readonly item: boolean; readonly lines: string[] } | null = null;
  let fence: string | null = null;
  for (const raw of text.replace(/<!--[\s\S]*?(?:-->|$)/g, " ").split("\n")) {
    const line = raw.replace(/\r$/, "").replace(/^ {0,3}(?:> ?)+/, "");
    if (fence !== null) {
      if (line.trim().startsWith(fence) && /^[`~]+$/.test(line.trim())) fence = null;
      continue;
    }
    const opens = FENCE.exec(line)?.[1];
    if (opens !== undefined) fence = opens;
    // A paragraph underlined is a heading, not a rule.
    if (UNDERLINE.test(line) && current !== null && !current.item) rules.pop();
    if (opens !== undefined || line.trim() === "" || HEADING.test(line) || UNDERLINE.test(line) || BREAK.test(line) || TABLE_ROW.test(line) || LINK_DEFINITION.test(line)) {
      current = null;
      continue;
    }
    const item = LIST_ITEM.test(line);
    if (current === null || item) {
      current = { item, lines: [] };
      rules.push(current);
    }
    current.lines.push(line);
  }
  return rules.map(({ lines }) => shown(lines)).filter((rule) => rule !== "");
}

// A rule's sentences, each ended by a full stop, question or exclamation mark and a space.
const sentencesOf = (rule: string) => rule.split(/(?<=[.!?]["'’”)\]]*)\s+/);

// Its words in one form, so a rule quoted without its markup or line breaks, or with other quote
// marks or accents composed differently, still reads the same.
const words = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ");

// The rule `quote` is, from the rule file at `path` in `files`, as the server read it: a whole rule
// or one whole sentence of one, long enough to be a rule. Null when it isn't one. `path` may be as
// the message names it, escaped for its tag.
export function quotedRule(files: ReadonlyArray<RuleFile>, path: string, quote: string) {
  const quoted = words(quote);
  if (quoted.split(" ").length < MIN_WORDS || quoted.replaceAll(" ", "").length < MIN_LETTERS) return null;
  for (const file of files) {
    if (file.path !== path && asAttribute(file.path) !== path) continue;
    for (const rule of rulesIn(file.text)) {
      const found = [rule, ...sentencesOf(rule)].find((candidate) => words(candidate) === quoted);
      if (found !== undefined) return { path: file.path, rule: found };
    }
  }
  return null;
}
