import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewFinding } from "@runnerbox/contracts";
import { leaveOut, withLeftOut } from "./leaveOut.ts";

const finding = (title: string, linkedFrom?: ReadonlyArray<number>): ReviewFinding => ({ priority: "P1", title, path: "src/a.ts", startLine: 3, endLine: 4, body: `${title} breaks.`, rule: null, code: [{ line: 3, text: "secret()" }], replacement: "fixed()", ...(linkedFrom === undefined ? {} : { linkedFrom }) });

test("a finding resting on a repository that may not be shown keeps its place and priority while open, with none of its words, and goes from the closed lists", () => {
  const carried = finding("Carried", [2]);
  const review = { findings: [finding("Kept"), finding("Open", [2]), carried], carried: [carried], fixed: [finding("Fixed", [2, 3])], dismissed: [finding("Dismissed", [2]), finding("Also kept", [3])] };
  const shown = leaveOut(review, new Set([2]));
  assert.equal(shown.left, 4, "a carried one is counted once, by its open copy");
  assert.deepEqual(shown.review.findings.map(({ priority, path, startLine, endLine }) => [priority, path, startLine, endLine]), review.findings.map(({ priority, path, startLine, endLine }) => [priority, path, startLine, endLine]));
  assert.deepEqual([shown.review.carried, shown.review.fixed, shown.review.dismissed?.map((each) => each.title)], [[], [], ["Also kept"]]);
  assert.deepEqual(shown.postable.map((each) => each.title), ["Kept"]);
  const words = JSON.stringify(shown.review.findings.slice(1));
  assert.ok(!/Open|Carried|secret|fixed\(\)|linkedFrom/.test(words));
});

test("the count goes above the footer, the comment's last paragraph", () => {
  assert.equal(withLeftOut("### Fix 1\n\n```\n\n<sub>x\n```\n\n<sub>Footer.</sub>", 2), "### Fix 1\n\n```\n\n<sub>x\n```\n\n2 findings are left out here: what they rest on may not be shown on this pull request now.\n\n<sub>Footer.</sub>");
  assert.equal(withLeftOut("text", 0), "text");
});
