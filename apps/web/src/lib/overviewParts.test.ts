import assert from "node:assert/strict";
import { test } from "node:test";
import type { DayTotals } from "@runnerbox/contracts";
import { overviewParts } from "./overviewParts.ts";

const day = (date: string, totals: Partial<DayTotals> = {}): DayTotals => ({
  day: date, jobs: 0, passed: 0, failed: 0, typicalWaitMs: null, ownMachinesMs: 0, githubMachinesMs: 0,
  reviews: 0, reviewsWithFindings: 0, typicalReviewMs: null, reviewCostUsd: 0, ...totals,
});
const NONE = { runners: "no", reviews: "no" } as const;

test("with no machine and no reviews, only CI on GitHub's runners shows", () => {
  assert.deepEqual(overviewParts([day("2026-12-20", { jobs: 40, githubMachinesMs: 3_600_000 })], NONE), { ownMachines: false, reviews: false });
});

test("a part with something earlier in the window shows, though this week has none", () => {
  const window = [day("2026-12-12", { ownMachinesMs: 60_000, reviewCostUsd: 0.2 }), day("2026-12-20")];
  assert.deepEqual(overviewParts(window, NONE), { ownMachines: true, reviews: true });
});

test("a part set up but quiet shows, so its zeros are true, and so does one not known", () => {
  assert.deepEqual(overviewParts([day("2026-12-20")], { runners: "yes", reviews: "unknown" }), { ownMachines: true, reviews: true });
});
