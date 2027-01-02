import assert from "node:assert/strict";
import { test } from "node:test";
import { quotedRule } from "../ruleQuotes.ts";
import { issueQuoted } from "./issueQuote.ts";
import type { PullIssue } from "./pullIssues.ts";

const issue = (title: string, text: string, cut: PullIssue["cut"] = null, titleCut = false): ReadonlyArray<PullIssue> => [{ number: 3, relation: "closes", state: "open", title, titleCut, text, cut }];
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

test("a table row is one whole item, its cells read in order", () => {
  const table = issue("Buttons", "| Button | What it does |\n|---|:--:|\n| Save | Keeps the **draft** |");
  assert.equal(quoted(table, "Save | Keeps the draft"), "Save | Keeps the draft");
  assert.equal(quoted(table, "Save Keeps the draft"), "Save | Keeps the draft");
});

test("no fragment passes for a whole request: not a part cut out by a tag in a sentence, a quote inside 「」, a short item without its lead-in, or a cut title", () => {
  assert.equal(quoted(issue("T", "Never use <details> to delete stored data."), "to delete stored data."), null);
  assert.equal(quoted(issue("T", "用户在设置页面说「不要删除任何数据。」但是可以归档旧的记录。"), "用户在设置页面说「不要删除任何数据。"), null);
  assert.equal(quoted(issue("T", "用户在设置页面说「不要删除任何数据。」但是可以归档旧的记录。"), "用户在设置页面说「不要删除任何数据。」但是可以归档旧的记录。"), "用户在设置页面说「不要删除任何数据。」但是可以归档旧的记录。");
  const never = issue("T", "The app must never:\n\n- delete stored data\n- send mail to every user at once, without asking first\n  - Also never:\n    - wipe the cache\n- log a token");
  assert.equal(quoted(never, "delete stored data"), null);
  assert.equal(quoted(never, "The app must never: delete stored data"), "The app must never: delete stored data");
  assert.equal(quoted(never, "wipe the cache"), null);
  assert.equal(quoted(never, "Also never: wipe the cache"), "Also never: wipe the cache");
  assert.equal(quoted(never, "The app must never: log a token"), "The app must never: log a token");
  assert.equal(quoted(never, "send mail to every user at once, without asking first"), "send mail to every user at once, without asking first");
  const title = "Keep the label of a waiting job. Show it on the queue page when its runner goes away and co…";
  assert.equal(quoted(issue(title, "", null, true), title), null);
  assert.equal(quoted(issue(title, "", null, true), "Keep the label of a waiting job."), "Keep the label of a waiting job.");
});

test("rule files keep their own bar: a short whole item or a table row isn't a rule", () => {
  assert.equal(quotedRule([{ path: "AGENTS.md", text: "- Add a dark mode" }], "AGENTS.md", "Add a dark mode"), null);
  assert.equal(quotedRule([{ path: "AGENTS.md", text: "| Rule |\n|---|\n| Every handler checks the caller's scope first |" }], "AGENTS.md", "Every handler checks the caller's scope first"), null);
});
