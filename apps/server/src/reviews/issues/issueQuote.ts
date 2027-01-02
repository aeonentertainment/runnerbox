import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { MIN_LETTERS, MIN_WORDS, partsIn, sentencesOf, words } from "../ruleQuotes.ts";
import type { PullIssue } from "./pullIssues.ts";

// Whether a finding's quote is an issue's words, as this review read that issue, so an issue finding
// never stands on a request the reviewer made up, and nothing is kept or posted from an issue that
// changed, moved or went since. Built on the rule files' check (ruleQuotes.ts), with what issues hold
// beside rules: the title stands apart from the text, a task list's box isn't part of its item, a
// table row is one item, a <details> block's text is text, and in a script written without spaces a
// sentence ends at its own full stop outside 「」 and 『』. A whole title, list item, row or paragraph
// may be short; one sentence of it needs a rule's length, and so does a short item taken without the
// lead-in it sits under, such as "The app must never:". What runs into a cut is never whole.

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const TASK_BOX = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[[ xX]\]\s+/gm;
// A line of <details> and <summary> tags alone, whose summary's text is read as its own paragraph.
const DETAILS = /^[ \t]*(?:(?:<\/?details\b[^>\n]*>|<summary\b[^>\n]*>[^<\n]*<\/summary>)[ \t]*)+$/gim;
const SUMMARY = /<summary\b[^>\n]*>([^<\n]*)<\/summary>/gi;

// Long enough to be a request rather than a phrase any issue holds, counted in characters for a
// script without spaces.
const longEnough = (quoted: string, whole: boolean) => {
  const letters = quoted.replaceAll(" ", "").length;
  if (SPACELESS.test(quoted)) return letters >= (whole ? 4 : 8);
  return whole ? quoted.split(" ").length >= 2 : quoted.split(" ").length >= MIN_WORDS && letters >= MIN_LETTERS;
};

// A run of a script without spaces cut at each full stop outside brackets, keeping a closing
// parenthesis after it.
const spacelessSentences = (text: string) => {
  const found: string[] = [];
  let [depth, from] = [0, 0];
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at] ?? "";
    if ("「『".includes(character)) depth += 1;
    else if ("」』".includes(character)) depth = Math.max(0, depth - 1);
    else if ("。！？".includes(character) && depth === 0) {
      while ("）)".includes(text[at + 1] ?? "-")) at += 1;
      found.push(text.slice(from, at + 1));
      from = at + 1;
    }
  }
  return [...found, text.slice(from)];
};
const sentences = (part: string) =>
  sentencesOf(part)
    .flatMap(spacelessSentences)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");

// What of an issue may be quoted, each marked whole or a sentence of something longer.
const quotable = (issue: PullIssue) => {
  const parts = partsIn(issue.text.replace(DETAILS, (line) => `\n\n${[...line.matchAll(SUMMARY)].map(([, summary]) => summary).join(" ")}\n\n`).replace(TASK_BOX, "$1"));
  // A cut's last part may stop mid-sentence, so only its sentences before the last are whole.
  const last = issue.cut === null ? undefined : parts.pop();
  const partly = (text: string) => sentences(text).slice(0, -1).map((sentence) => ({ text: sentence, whole: false }));
  return [
    ...(issue.titleCut ? partly(issue.title.replace(/…$/, "")) : [{ text: issue.title, whole: true }]),
    ...parts.flatMap(({ text, lead }) => [...(lead === null ? [] : [{ text: `${lead} ${text}`, whole: true }]), { text, whole: lead === null }, ...sentences(text).map((sentence) => ({ text: sentence, whole: false }))]),
    ...(last === undefined ? [] : partly(last.text)),
  ];
};

// The issue `number` with `quote` in the server's text of it, or null when the review didn't read
// that issue or the quote isn't in it.
export function issueQuoted(issues: ReadonlyArray<PullIssue>, number: number, quote: string) {
  const issue = issues.find((each) => each.number === number);
  const quoted = words(quote);
  if (issue === undefined || quoted === "") return null;
  const found = quotable(issue).find((each) => words(each.text) === quoted && longEnough(quoted, each.whole));
  return found === undefined ? null : { number, quote: found.text };
}

// A kept finding as it may be kept now: its issue only while this review read it with the quote
// still in it, and otherwise the finding alone.
export function withIssueRead(finding: ReviewFinding, issues: ReadonlyArray<PullIssue>): ReviewFinding {
  if (finding.issue === undefined) return finding;
  const { issue, ...rest } = finding;
  const still = issueQuoted(issues, issue.number, issue.quote);
  return still === null ? rest : { ...rest, issue: still };
}

// A kept review with nothing of its issues: what a comment posted later than its own run holds.
export function withoutIssues({ issues: _issues, ...review }: Review): Review {
  const none = (list: ReadonlyArray<ReviewFinding> | undefined) => list?.map((finding) => withIssueRead(finding, []));
  const [fixed, dismissed, carried] = [none(review.fixed), none(review.dismissed), none(review.carried)];
  return { ...review, findings: review.findings.map((finding) => withIssueRead(finding, [])), ...(fixed === undefined ? {} : { fixed }), ...(dismissed === undefined ? {} : { dismissed }), ...(carried === undefined ? {} : { carried }) };
}
