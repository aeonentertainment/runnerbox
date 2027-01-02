import { coverageLine, localResult, mayClear, type Review, type ReviewFinding, type ReviewFlowStep } from "@runnerbox/contracts";
import { MAX_EARLIER } from "../mcp/reviewTool.ts";
import { MAX_OPEN } from "./openFindings.ts";

// The comment a finished review leaves on its pull request, as Markdown. It's posted under the
// owner's own name, so nothing the reviewer wrote may act there: its words are data from a model
// that read code anyone could have written. They're shown as plain text, with no mention that
// would notify someone, no link or reference of any kind, and no markup of their own. Only this file's own
// structure, the link it builds to the reviewed lines, and the code excerpts in their fences are
// Markdown.

// GitHub refuses a comment longer than 65,536 characters.
const MAX_CHARS = 60_000;
const FOOTER = "Posted by RunnerBox";
// A zero-width space. After Markdown is rendered, GitHub goes over the text and links what it
// recognises, whatever was escaped: names, issues and pull requests by number or by path,
// addresses, commit hashes, advisories, a repository's own ticket prefixes, and maths between
// dollar signs. Every one of those is letters and digits held together by punctuation, or a long
// run of hex digits. So rather than list them, one of these goes around every punctuation
// character, between a letter and a digit, and into any long run of hex digits, and nothing the
// reviewer wrote is left whole enough to recognise.
const GAP = "\u200b";
const PUNCTUATION = /[!-/:-@[-`{-~]/;
// GitHub links a commit by seven or more hex digits, so no run is left longer than six.
const HEX_RUN = 6;

// Letters and symbols that draw nothing, which a long run of would read as a blank line and so
// as the start of a paragraph the reviewer never had.
export const BLANK = /[\u115f\u1160\u2800\u3164\uffa0]/g;
// One line, with nothing invisible of the reviewer's own left in it: line breaks and tabs become
// spaces, and control and formatting characters go, among them the ones that reverse the reading
// order or hide text, and any gap the reviewer placed to line up with ours.
// Default-ignorable code points go too, variation selectors and the ones Unicode keeps for later
// among them: a font draws nothing for them.
const clean = (text: string) => text.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu, "").replace(BLANK, "").trim();

// The text with a gap wherever GitHub could otherwise recognise something, each character written
// by `write`, which escapes it for where the text is going.
const inert = (text: string, write: (character: string) => string) => {
  let out = "";
  let before: "letter" | "digit" | "other" = "other";
  let hex = 0;
  for (const character of clean(text)) {
    const kind = /\p{N}/u.test(character) ? "digit" : /\p{L}/u.test(character) ? "letter" : "other";
    hex = /[0-9a-f]/i.test(character) ? hex + 1 : 0;
    if (PUNCTUATION.test(character)) out += `${GAP}${write(character)}${GAP}`;
    else out += `${(kind !== "other" && before !== "other" && kind !== before) || (hex > HEX_RUN && (hex - 1) % HEX_RUN === 0) ? GAP : ""}${write(character)}`;
    before = kind;
  }
  return out;
};

// For a Markdown paragraph: every ASCII punctuation character escaped, which Markdown allows for
// all of them, so none starts a link, emphasis, a list, a heading, a tag or anything else.
export const asText = (text: string) => inert(text, (character) => (PUNCTUATION.test(character) ? `\\${character}` : character));

// For inside this file's own HTML tags, where Markdown's escapes aren't read: everything but
// letters, digits and spaces as a character reference, so no tag or reference of the reviewer's survives.
const asHtml = (text: string) => inert(text, (character) => (/[A-Za-z0-9 ]/.test(character) ? character : `&#${character.codePointAt(0)};`));

// GitHub stops honouring a fence somewhere past 250 backticks, and the code after it would render
// as Markdown. So a run that long in the code is cut with a gap, and the fence stays short.
const LONGEST_RUN = 100;
// A line of the excerpt longer than this is cut, so one minified line can't crowd the rest out.
const LONGEST_LINE = 400;
// A fence longer than any run of backticks in what it holds, so the code can't close it. Each
// line stays one line, and keeps nothing that reverses or hides text.
const fenced = (lines: ReadonlyArray<string>) => {
  const shown = lines.map((line) => line.replace(/[\r\n\u2028\u2029\u0085]/g, " ").replace(/[\p{Cf}\p{Cs}]/gu, "").replace(BLANK, "").replace(new RegExp(`\`{${LONGEST_RUN}}(?=\`)`, "g"), (run) => `${run}${GAP}`)).map((line) => {
    // Cut by character, not by half of one, so the comment stays text GitHub will take.
    const characters = [...line];
    return characters.length > LONGEST_LINE ? `${characters.slice(0, LONGEST_LINE).join("")}…` : line;
  });
  const longest = Math.max(2, ...shown.flatMap((line) => [...line.matchAll(/`+/g)].map((run) => run[0].length)));
  const fence = "`".repeat(longest + 1);
  return [fence, ...shown, fence].join("\n");
};

// The lines a finding points at, when they're line numbers a file could have.
const MAX_LINE = 10_000_000;
const isLine = (line: number) => Number.isSafeInteger(line) && line >= 1 && line <= MAX_LINE;
const range = (finding: ReviewFinding, join: string, prefix = "") =>
  isLine(finding.startLine) ? `${prefix}${finding.startLine}${isLine(finding.endLine) && finding.endLine > finding.startLine ? `${join}${prefix}${finding.endLine}` : ""}` : "";

// The reviewed lines on GitHub, at the commit they were found on, so the link stays right after
// later pushes: the review's own, or an earlier review's for a finding it carried. The path is the reviewer's word, so it becomes a link only when it names a file
// plainly, each part of it percent-encoded so nothing in it can end the link or leave the commit.
const linesUrl = (site: string, review: Review, finding: ReviewFinding) => {
  // A path with half of a character pair in it can't be encoded at all.
  if (!finding.path.isWellFormed()) return null;
  const parts = finding.path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || /[\u0000-\u001f\u007f]/.test(part))) return null;
  const path = parts.map((part) => encodeURIComponent(part).replace(/[!'()*~]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
  const fragment = range(finding, "-", "L");
  return `${site}/${review.repo}/blob/${finding.commit ?? review.headSha}/${path}${fragment ? `#${fragment}` : ""}`;
};

// A part or a message in the diagram, kept to letters, digits, spaces and a little punctuation, so
// none of it is Mermaid's own syntax and nothing in it can end the block.
const diagramText = (text: string, max: number) =>
  [...clean(text).replace(/[^\p{L}\p{N} .,'()/_-]/gu, "").replace(/\s+/g, " ").trim()].slice(0, max).join("") || "?";

// The flow as a sequence diagram GitHub draws. Each part gets an ID of the server's own, and the
// reviewer's name for it is only its label.
export function flowDiagram(flow: ReadonlyArray<ReviewFlowStep>) {
  const parts = [...new Set(flow.flatMap((step) => [diagramText(step.from, 40), diagramText(step.to, 40)]))];
  const id = (name: string) => `P${parts.indexOf(diagramText(name, 40)) + 1}`;
  return [
    "```mermaid",
    "sequenceDiagram",
    ...parts.map((name, index) => `  participant P${index + 1} as ${name}`),
    ...flow.map((step) => `  ${id(step.from)}->>${id(step.to)}: ${diagramText(step.says, 80)}`),
    "```",
  ].join("\n");
}

// A review of a merged pull request says so first: what it found is already on the base branch.
const AFTER_MERGE = "This review ran after the pull request merged, so anything it found is already on the base branch.";

const headline = (review: Review) => {
  // A local model's review gives what it found, never an all-clear.
  if (!mayClear(review)) return localResult(review);
  const p1 = review.findings.filter((finding) => finding.priority === "P1").length;
  const p2 = review.findings.length - p1;
  if (p1 > 0) return review.merged ? `Fix ${p1}` : `Fix ${p1} before merging`;
  if (p2 > 0) return p2 === 1 ? "1 thing to consider" : `${p2} things to consider`;
  return (review.fixed?.length ?? 0) + (review.dismissed?.length ?? 0) > 0 ? "No problems left" : "No problems found";
};

// A rule finding is labelled as one beside its priority, so it reads apart from a bug's.
const label = (finding: ReviewFinding) => (finding.rule === null ? finding.priority : `${finding.priority} · Rule`);
// The rule it breaks and, when known, the file it's from, both the repository's text.
const ruleLine = (finding: ReviewFinding) =>
  finding.rule === null ? [] : [`Rule it breaks${finding.ruleFile === undefined ? "" : `, from ${asText(finding.ruleFile)}`}: ${asText(finding.rule)}`, ""];

// What an issue asks that a finding says the change misses or contradicts, in the issue's own words.
// The issue is the pull request's repository's, so its number links to what readers can already see.
// A whole paragraph may be quoted, so what's posted is cut.
const MAX_QUOTE_CHARS = 400;
const ISSUE_LINE = "Asked in #";
const issueLine = (finding: ReviewFinding) => {
  if (finding.issue === undefined) return [];
  const { number, quote } = finding.issue;
  return [`${ISSUE_LINE}${number}: ${asText(quote.length > MAX_QUOTE_CHARS ? `${quote.slice(0, MAX_QUOTE_CHARS).toWellFormed()}…` : quote)}`, ""];
};
// A finding's comment as told to the turn that answers a reply to it, which reads no issue.
export const withoutIssueLine = (body: string) => body.replace(new RegExp(`^${ISSUE_LINE}\\d+: .*(?:\\n\\n?|$)`, "gm"), "");
// The issues the review checked the change against, by number. Why none could be read is the app's alone.
const issuesNote = (review: Review) => {
  const read = review.issues?.read ?? [];
  return read.length === 0 ? [] : [`Checked against ${read.map(({ number }) => `#${number}`).join(", ")}.`, ""];
};

// The first few of what was cut or left out of the rule files, in the server's own words, so a
// reader of the pull request knows which rules weren't all checked. Nothing when nothing was:
// a repository without rule files has nothing to say. Bounded, since a path in it can be any length.
const NOTED_CUTS = 3;
const MAX_NOTE_CHARS = 1000;
const rulesNote = (review: Review) => {
  const cut = review.ruleFiles?.cut ?? [];
  if (cut.length === 0) return [];
  const more = cut.length - NOTED_CUTS;
  const note = `Rule files: ${cut.slice(0, NOTED_CUTS).join(" ")}${more > 0 ? ` And ${more} more.` : ""}`;
  return [asText(note.length > MAX_NOTE_CHARS ? `${note.slice(0, MAX_NOTE_CHARS)}…` : note), ""];
};

// Earlier findings this review closed, which may still sit on their lines: the ones it found no
// longer hold, and the ones the owner said weren't a problem.
const closedList = (heading: string, findings: ReadonlyArray<ReviewFinding> = []) =>
  findings.length === 0 ? [] : [`#### ${heading}`, "", ...findings.map((finding) => `- **${finding.priority}** ${asText(finding.title)}`), ""];
// Open findings past the most a reviewer is given are carried and counted, but nobody checked them this time.
const uncheckedLine = (review: Review) =>
  review.unchecked === undefined || review.carried !== undefined
    ? []
    : [`${review.unchecked} of the open ${review.unchecked === 1 ? "finding" : "findings"} from earlier reviews ${review.unchecked === 1 ? "wasn't" : "weren't"} checked again: ${review.local === undefined ? `a review is given at most ${MAX_EARLIER}, the highest priority and newest first` : "a review on a local model doesn't check earlier findings"}.`, ""];
// What a local model's review didn't read or settle.
const coverageLines = (review: Review) => {
  // The server's own words, with the change's paths escaped.
  const said = review.coverage === undefined ? null : coverageLine(review.coverage, asText);
  return said === null ? [] : [said, ""];
};

// Open findings past the most a review keeps are dropped from it, so they're in neither the headline nor the status.
const droppedLine = (review: Review) =>
  review.dropped === undefined ? [] : [`${review.dropped} more open ${review.dropped === 1 ? "finding" : "findings"} from earlier reviews ${review.dropped === 1 ? "was" : "were"} dropped and ${review.dropped === 1 ? "isn't" : "aren't"} counted here or in the status: a review keeps at most ${MAX_OPEN}, the highest priority and newest first.`, ""];

const NO_FILE = "Its file can't be named here.";

// `withCode` leaves the excerpt out, for a finding that wouldn't fit with it.
const detail = (site: string, review: Review, finding: ReviewFinding, withCode: boolean) => {
  const url = linesUrl(site, review, finding);
  // Only a finding left out for a linked repository (leaveOut.ts) has no path.
  const where = finding.path === "" ? NO_FILE : asText(`${finding.path}${range(finding, "-") ? `:${range(finding, "-")}` : ""}`);
  return [
    `<details><summary><b>${label(finding)}</b> ${asHtml(finding.title)}</summary>`,
    "",
    url === null ? where : `[${where}](${url})`,
    "",
    ...finding.body.split(/\n{2,}/).flatMap((paragraph) => (clean(paragraph) === "" ? [] : [asText(paragraph), ""])),
    ...ruleLine(finding),
    ...issueLine(finding),
    ...(!withCode || finding.code.length === 0 ? [] : [fenced(finding.code.map((line) => line.text)), ""]),
    "</details>",
  ].join("\n");
};

// One finding, left on the lines it points at, with the same care as the summary, and its
// suggested fix when there's one to post (suggestedFix.ts).
export function findingComment(finding: ReviewFinding, suggestion: string | null = null) {
  return [
    `**${label(finding)}** ${asText(finding.title)}`,
    "",
    ...finding.body.split(/\n{2,}/).flatMap((paragraph) => (clean(paragraph) === "" ? [] : [asText(paragraph), ""])),
    ...ruleLine(finding),
    ...issueLine(finding),
    ...(suggestion === null ? [] : [suggestion, ""]),
    `<sub>${FOOTER}.</sub>`,
  ].join("\n");
}

// `site` is where GitHub's pages are, which only a test changes.
export function reviewComment(review: Review, site = "https://github.com") {
  const head = [
    ...(review.merged ? [AFTER_MERGE, ""] : []),
    `### ${headline(review)}`,
    "",
    ...coverageLines(review),
    [review.score === null ? null : `Confidence ${review.score} of 5`, review.impact === null ? null : `${review.impact} impact`].filter((part) => part !== null).join(" · "),
    "",
    ...(review.summary ? ["#### What this change does", "", asText(review.summary), ""] : []),
    ...(review.flow && review.flow.length > 0 ? ["#### How it flows", "", flowDiagram(review.flow), ""] : []),
    ...(review.reach === null ? [] : [asText(review.reach), ""]),
    ...(review.verdict === null ? [] : [asText(review.verdict), ""]),
    ...closedList("No longer holding", review.fixed),
    ...closedList("Dismissed by the owner", review.dismissed),
    // A review on a local model leaves earlier findings unchecked, apart from its own and its count.
    ...closedList("From earlier reviews, not checked again", review.carried),
    ...uncheckedLine(review),
    ...droppedLine(review),
    ...rulesNote(review),
    ...issuesNote(review),
  ];
  // The model's name is the account's, so it's text; the rest is the server's own words.
  const by = review.local === undefined ? "" : ` Reviewed by ${asText(review.local.model)} on the owner's machine.`;
  const foot = ["", `<sub>Reviewed commit <code>${review.headSha.slice(0, 7)}</code>.${by} ${FOOTER}.</sub>`];
  const details: string[] = [];
  let used = [...head, ...foot].join("\n").length;
  let left = 0;
  // A finding that doesn't fit is shown without its code, and left out only if that doesn't fit
  // either. The ones after it still get their chance.
  for (const finding of review.findings) {
    const next = [true, false].map((withCode) => detail(site, review, finding, withCode)).find((each) => used + each.length + 1 <= MAX_CHARS);
    if (next === undefined) left += 1;
    else {
      details.push(next);
      used += next.length + 1;
    }
  }
  return [...head, ...details, ...(left > 0 ? ["", `${left} more ${left === 1 ? "finding is" : "findings are"} in RunnerBox, too long to show here.`] : []), ...foot].join("\n");
}
