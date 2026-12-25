import assert from "node:assert/strict";
import { test } from "node:test";
import { coverage } from "./sync-progress.ts";

const progress = { runs: 4, jobsRead: 3, added: 3, readSince: "2026-01-02T00:04:00Z" };

test("a note on a stopped sync claims only the newest runs read without a gap", () => {
  // Runs 4 to 1, with 3 stopped: 4, 2 and 1 are stored.
  assert.match(coverage({ ...progress, runsRead: 3, newestRead: 1 }), /: the newest 1 of ~4 runs, and 2 older runs besides\.$/);
  // With 4 stopped instead, nothing from the newest is whole.
  assert.equal(coverage({ ...progress, runsRead: 3, newestRead: 0, readSince: null }), "It read 3 of ~4 runs, but not the newest, so the report leaves out the latest.");
});
