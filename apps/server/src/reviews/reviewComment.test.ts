import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewFinding } from "@runnerbox/contracts";
import { asText, findingComment, withoutIssueLine } from "./reviewComment.ts";

const finding: ReviewFinding = { priority: "P2", title: "The label isn't shown", path: "src/queue.ts", startLine: 8, endLine: 8, body: "The page drops it.", rule: null, code: [] };

test("a finding's comment quotes the issue it names, cut to 400 characters, and the answer's copy of it leaves the quote out", () => {
  const quote = `${"The queue page shows the label. ".repeat(20)}`;
  const posted = findingComment({ ...finding, issue: { number: 3, quote } });
  const line = posted.split("\n").find((each) => each.startsWith("Asked in #3: ")) ?? "";
  assert.ok(line.endsWith("…") && line.length < 700);
  assert.equal(withoutIssueLine(posted), findingComment(finding));
});

test("characters a font may draw as nothing never reach a posted comment", () => {
  assert.equal(asText("a\u2065b\ufff0c\u{e0080}d\ufe0fe\u{e0100}f\u180bg\u034fh\u3164i"), "abcdefghi");
});
