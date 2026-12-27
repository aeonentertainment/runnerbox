import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewFinding } from "@runnerbox/contracts";
import { leaveOut, withLeftOut } from "./leaveOut.ts";

const finding = (title: string, linkedFrom?: ReadonlyArray<number>): ReviewFinding => ({ priority: "P1", title, path: "src/a.ts", startLine: 3, endLine: 4, body: `${title} breaks.`, rule: null, code: [{ line: 3, text: "secret()" }], replacement: "fixed()", ...(linkedFrom === undefined ? {} : { linkedFrom }) });

test("a finding resting on a repository that may not be shown keeps its place and priority while open, with none of its words, and goes from the closed lists", () => {
  const review = { findings: [finding("Kept"), finding("Open", [2])], fixed: [finding("Fixed", [2, 3])], dismissed: [finding("Dismissed", [2]), finding("Also kept", [3])] };
  const shown = leaveOut(review, new Set([2]));
  assert.equal(shown.left, 3);
  assert.deepEqual(shown.review.findings.map(({ priority, path, startLine, endLine }) => [priority, path, startLine, endLine]), review.findings.map(({ priority, path, startLine, endLine }) => [priority, path, startLine, endLine]));
  assert.deepEqual([shown.review.fixed, shown.review.dismissed?.map((each) => each.title)], [[], ["Also kept"]]);
  assert.deepEqual(shown.postable.map((each) => each.title), ["Kept"]);
  assert.ok(!/Open|secret|fixed\(\)|linkedFrom/.test(JSON.stringify(shown.review.findings[1])));
});

test("a local review's carried finding, which has no open copy, is counted when left out, and a placeholder keeps no location the server didn't read", () => {
  const unread = { ...finding("Unread", [2]), path: "lib/elsewhere.ts", code: [] };
  const shown = leaveOut({ findings: [unread], carried: [finding("Carried", [2]), finding("Carried too")] }, new Set([2]));
  assert.equal(shown.left, 2);
  assert.deepEqual(shown.review.carried?.map((each) => each.title), ["Carried too"]);
  assert.deepEqual([shown.review.findings[0]?.priority, shown.review.findings[0]?.path, shown.review.findings[0]?.startLine], ["P1", "", 0]);
});

test("the count goes above the footer, the comment's last paragraph", () => {
  assert.equal(withLeftOut("### Fix 1\n\n```\n\n<sub>x\n```\n\n<sub>Footer.</sub>", 2), "### Fix 1\n\n```\n\n<sub>x\n```\n\n2 findings are left out here: what they rest on may not be shown on this pull request now.\n\n<sub>Footer.</sub>");
  assert.equal(withLeftOut("text", 0), "text");
});
