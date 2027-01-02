import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { MIN_LETTERS, MIN_WORDS, rulesIn, sentencesOf, words } from "../ruleQuotes.ts";
import type { PullIssue } from "./pullIssues.ts";

// Whether a finding's quote is an issue's words, as this review read that issue, so an issue finding
// never stands on a request the reviewer made up, and nothing is kept or posted from an issue that
// changed, moved or went since. Built on the rule files' check (ruleQuotes.ts), with what issues hold
// beside rules: the title stands apart from the text, a task list's box isn't part of its item, a
// <details> block's text is text, and in a script written without spaces a sentence ends at its own
// full stop. A whole title, list item or paragraph may be short; one sentence of it needs a rule's
// length. What runs into a cut is never whole.

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SPACELESS_STOP = /(?<=[。！？][」』）]*)/u;
const TASK_BOX = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[[ xX]\]\s+/gm;
const DETAILS = /<\/?details\b[^>]*>|<summary\b[^>]*>([\s\S]*?)<\/summary>/gi;

// Long enough to be a request rather than a phrase any issue holds, counted in characters for a
// script without spaces.
const longEnough = (quoted: string, whole: boolean) => {
  const letters = quoted.replaceAll(" ", "").length;
  if (SPACELESS.test(quoted)) return letters >= (whole ? 4 : 8);
  return whole ? quoted.split(" ").length >= 2 : quoted.split(" ").length >= MIN_WORDS && letters >= MIN_LETTERS;
};

const sentences = (rule: string) =>
  sentencesOf(rule)
    .flatMap((sentence) => sentence.split(SPACELESS_STOP))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");

// What of an issue may be quoted, each marked whole or a sentence of something longer.
const quotable = (issue: PullIssue) => {
  const rules = rulesIn(issue.text.replace(DETAILS, (_, summary: string | undefined) => `\n\n${summary ?? ""}\n\n`).replace(TASK_BOX, "$1"));
  // A cut text's last part may stop mid-sentence, so only its sentences before the last are whole.
  const last = issue.cut === null ? undefined : rules.pop();
  return [
    { text: issue.title, whole: true },
    ...rules.flatMap((rule) => [{ text: rule, whole: true }, ...sentences(rule).map((text) => ({ text, whole: false }))]),
    ...(last === undefined ? [] : sentences(last).slice(0, -1).map((text) => ({ text, whole: false }))),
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
