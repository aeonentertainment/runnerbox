import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewFinding } from "@runnerbox/contracts";
import { findingKey, openFindings } from "./openFindings.ts";

const finding = (title: string, path: string): ReviewFinding => ({ priority: "P1", title, path, startLine: 3, endLine: 3, body: "b", rule: null, code: [] });
const open = finding("A waiting job has no label", "src/queue.ts");

test("a finding in another file that names an earlier one is a new finding, and the earlier one stays open", () => {
  const other = { ...finding("Tokens leak in logs", "src/log.ts"), earlier: "E1" };
  const { findings, fixed } = openFindings([open], [other], []);
  assert.deepEqual([findings.map(findingKey), fixed], [[findingKey(open), "P1\nsrc/log.ts\nTokens leak in logs"], []]);
});

test("of two findings naming the same earlier one, only the first is it; the second is new", () => {
  const { findings } = openFindings([open], [{ ...finding("Labels crash", "src/queue.ts"), earlier: "E1" }, { ...finding("Labels are empty", "src/queue.ts"), earlier: "E1" }], []);
  assert.deepEqual(findings.map((each) => [each.title, findingKey(each)]), [
    ["Labels crash", findingKey(open)],
    ["Labels are empty", "P1\nsrc/queue.ts\nLabels are empty"],
  ]);
});
