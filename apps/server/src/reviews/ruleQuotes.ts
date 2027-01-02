import type { RuleFile } from "./ruleFiles.ts";
import { asAttribute } from "../prompts/asAttribute.ts";

// Whether a rule finding's quote is a rule the server read at the base, so a rule finding never
// stands on a rule the reviewer made up, read at the head, stitched together from two, or cut down
// to a part that says something else. What's posted is the server's own text of the rule.

// A shorter rule would be a phrase almost any file holds.
export const MIN_WORDS = 4;
export const MIN_LETTERS = 20;

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s+|$)/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const UNDERLINE = /^ {0,3}(?:=+|-+)\s*$/;
const BREAK = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]+\]:\s/;
const INDENTED = /^(?: {0,3}\t| {4})/;
const HTML_BLOCK = /^ {0,3}<[a-z/!?]/i;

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

// A block as the parse goes: a paragraph, a list item, a table row, or a heading or break that ends
// whatever came before. `lead` is the paragraph or item a list item sits under when that one ends in a
// colon, such as "The app must never:".
type Block = { readonly kind: "paragraph" | "item" | "row" | "break"; readonly indent: number; readonly lines: string[]; readonly lead: Block | null };
const endsInColon = (block: Block) => shown(block.lines).endsWith(":");
const leadOf = (blocks: ReadonlyArray<Block>, indent: number) => {
  for (const block of blocks.toReversed()) {
    if (block.kind === "break" || block.kind === "row") return null;
    if (block.kind === "paragraph") return endsInColon(block) ? block : null;
    if (block.indent === indent) return block.lead;
    if (block.indent < indent) return endsInColon(block) ? block : null;
  }
  return null;
};
// A table row's cells, as a reader takes them in. The row under the header holds no words.
const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim())
    .filter((cell) => cell !== "")
    .join(" | ");

// A file's parts: each list item and each paragraph, with its wrapped lines joined and the lead-in it
// sits under, and each table row. Headings, fenced and indented code, HTML comments and blocks and
// link definitions aren't parts, and a link's target isn't part of one.
export function partsIn(text: string) {
  const blocks: Block[] = [];
  let current: Block | null = null;
  let fence: string | null = null;
  let html = false;
  // An indented block after a list item, even past a blank line, is part of the item, not code.
  let inList = false;
  for (const raw of text.replace(/<!--[\s\S]*?(?:-->|$)/g, " ").split("\n")) {
    const line = raw.replace(/\r$/, "").replace(/^ {0,3}(?:> ?)+/, "");
    if (fence !== null) {
      if (line.trim().startsWith(fence) && /^[`~]+$/.test(line.trim())) fence = null;
      continue;
    }
    // An HTML block runs to the next blank line.
    if (html || HTML_BLOCK.test(line)) {
      html = line.trim() !== "";
      current = null;
      continue;
    }
    if (current === null && !inList && INDENTED.test(line)) continue;
    const opens = FENCE.exec(line)?.[1];
    if (opens !== undefined) fence = opens;
    // A paragraph underlined is a heading, not a part.
    if (UNDERLINE.test(line) && current !== null && current.kind === "paragraph") blocks.pop();
    if (HEADING.test(line) || BREAK.test(line)) inList = false;
    if (HEADING.test(line) || BREAK.test(line) || UNDERLINE.test(line)) blocks.push({ kind: "break", indent: 0, lines: [], lead: null });
    if (TABLE_ROW.test(line)) blocks.push({ kind: "row", indent: 0, lines: [cellsOf(line)], lead: null });
    if (opens !== undefined || line.trim() === "" || HEADING.test(line) || UNDERLINE.test(line) || BREAK.test(line) || TABLE_ROW.test(line) || LINK_DEFINITION.test(line)) {
      current = null;
      continue;
    }
    const item = LIST_ITEM.test(line);
    if (current === null) inList = item || (inList && /^\s/.test(line));
    if (current === null || item) {
      const indent = line.length - line.trimStart().length;
      current = { kind: item ? "item" : "paragraph", indent, lines: [], lead: item ? leadOf(blocks, indent) : null };
      blocks.push(current);
    }
    current.lines.push(line);
  }
  return blocks.flatMap(({ kind, lines, lead }) => (kind === "break" || shown(lines) === "" ? [] : [{ text: shown(lines), row: kind === "row", lead: lead === null ? null : shown(lead.lines) }]));
}

// A rule file's rules: each list item and each paragraph (partsIn). A table row isn't a rule.
export const rulesIn = (text: string) => partsIn(text).flatMap((part) => (part.row ? [] : [part.text]));

// A rule's sentences, each ended by a full stop, question or exclamation mark and a space, before a
// capital or a digit. Never after an abbreviation, whose split would leave a part that says the
// opposite: "Do not, e.g. for speed, disable it" holds no sentence "for speed, disable it".
const SENTENCE_BREAK = /(?<=[.!?]["'’”)\]]*)(?<!\b(?:[Ee]\.g|[Ii]\.e|[Ee]tc|[Vv]s|[Cc]f)\.["'’”)\]]*)\s+(?=["'‘“(\[]*[\p{Lu}\p{N}])/u;
export const sentencesOf = (rule: string) => rule.split(SENTENCE_BREAK);

// Its words in one form, so a rule quoted without its markup or line breaks, or with other quote
// marks or accents composed differently, still reads the same.
export const words = (text: string) =>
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
