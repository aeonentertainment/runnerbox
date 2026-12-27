import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewFinding } from "@runnerbox/contracts";
import { linkedReachOf } from "./linkedReach.ts";

const finding = (linkedFrom?: ReadonlyArray<number>): ReviewFinding => ({ priority: "P1", title: "A defect", path: "src/a.ts", startLine: 1, endLine: 1, body: "It breaks.", rule: null, code: [], ...(linkedFrom === undefined ? {} : { linkedFrom }) });

test("a review's reach is the linked repositories that weren't public it opened, and those its findings, carried ones too, came from", () => {
  const review = {
    linked: [{ repo: "owner/lib", commit: "a".repeat(40), id: 2, public: false }, { repo: "owner/docs", commit: "b".repeat(40), id: 3, public: true }],
    findings: [finding([2]), finding()],
    carried: [finding([5, 2])],
  };
  assert.deepEqual(linkedReachOf(review), [{ id: 2, name: "owner/lib" }, { id: 5 }]);
  assert.deepEqual(linkedReachOf({ findings: [finding()] }), []);
});

test("a review's reach also counts its own mark, and the findings it lists as fixed or dismissed", () => {
  assert.deepEqual(linkedReachOf({ findings: [], linkedFrom: [7], fixed: [finding([8])], dismissed: [finding([9])] }), [{ id: 7 }, { id: 8 }, { id: 9 }]);
});
