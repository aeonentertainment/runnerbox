import assert from "node:assert/strict";
import { test } from "node:test";
import { quotedRule } from "../ruleQuotes.ts";
import { issueQuoted } from "./issueQuote.ts";
import type { PullIssue } from "./pullIssues.ts";

const issue = (title: string, text: string, cut: PullIssue["cut"] = null): ReadonlyArray<PullIssue> => [{ number: 3, relation: "closes", state: "open", title, text, cut }];
const quoted = (issues: ReadonlyArray<PullIssue>, quote: string) => issueQuoted(issues, 3, quote)?.quote ?? null;

test("an issue's words are quotable as issues write them: a short whole item, a ticked one, text in <details>, a sentence with no spaces, and a title apart from the text", () => {
  assert.equal(quoted(issue("Dark mode", "- Add a dark mode\n- [x] The queue page shows the **label** of every job."), "add a dark mode"), "Add a dark mode");
  assert.equal(quoted(issue("Dark mode", "- [x] The queue page shows the **label** of every job."), "The queue page shows the label of every job."), "The queue page shows the label of every job.");
  assert.equal(quoted(issue("Dark mode", "<details>\n<summary>More</summary>\nThe queue page shows the label of every job.\n</details>"), "The queue page shows the label of every job."), "The queue page shows the label of every job.");
  assert.equal(quoted(issue("深色模式", "设置里必须可以打开深色模式。其他页面不变。"), "设置里必须可以打开深色模式。"), "设置里必须可以打开深色模式。");
  // A title holding an HTML comment's start, or a fence, hides neither itself nor the text.
  assert.equal(quoted(issue("Keep the label <!-- for now", "The queue page shows the label of every job."), "The queue page shows the label of every job."), "The queue page shows the label of every job.");
  assert.equal(quoted(issue("Keep the label <!-- for now", ""), "Keep the label <!-- for now"), "Keep the label <!-- for now");
  assert.equal(quoted(issue("```Keep the label", "The queue page shows the label of every job."), "The queue page shows the label of every job."), "The queue page shows the label of every job.");
});

test("a quote that isn't a whole part of the issue as read is refused: made up, part of a sentence, too short, or running into the cut", () => {
  const asked = issue("Labels", "The queue page shows the label of every job, and the runner page shows none.\n\n- Dark");
  assert.equal(quoted(asked, "The queue page shows every job's runner."), null);
  assert.equal(quoted(asked, "the runner page shows none"), null);
  assert.equal(quoted(asked, "Dark"), null);
  assert.equal(issueQuoted(asked, 4, "The queue page shows the label of every job, and the runner page shows none."), null);
  const cut = issue("Labels", "The queue page shows the label of every job. The runner page shows the label of", { kept: 80, of: 200 });
  assert.equal(quoted(cut, "The queue page shows the label of every job."), "The queue page shows the label of every job.");
  assert.equal(quoted(cut, "The runner page shows the label of"), null);
  assert.equal(quoted(cut, "The queue page shows the label of every job. The runner page shows the label of"), null);
});

test("rule files keep their own bar: a short whole item isn't a rule", () => {
  assert.equal(quotedRule([{ path: "AGENTS.md", text: "- Add a dark mode" }], "AGENTS.md", "Add a dark mode"), null);
});
