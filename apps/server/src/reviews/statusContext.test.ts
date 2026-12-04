import assert from "node:assert/strict";
import { test } from "node:test";
import { baseName, statusContext } from "./statusContext.ts";

test("each base branch has a context of its own, which no other branch's name can be made to match", () => {
  assert.equal(statusContext(baseName("main")), "RunnerBox review / main");
  assert.equal(baseName("release/2.x"), "release/2.x");
  // A name that reads like main once hidden or odd characters are cleaned isn't main.
  for (const lookalike of ["main‮", "main ", "ma​in", "main~1", "mаin"]) {
    assert.notEqual(baseName(lookalike), "main");
    assert.match(baseName(lookalike), /~[0-9a-f]{24}$/);
  }
  // Two long names alike up to the cut stay apart, and stay short enough to read.
  const long = "feature/".padEnd(150, "x");
  assert.notEqual(baseName(`${long}a`), baseName(`${long}b`));
  assert.ok(statusContext(baseName(`${long}a`)).length < 120);
  // A branch whose own name looks hashed is hashed again, so it can't stand in for a long one.
  assert.notEqual(baseName(baseName(`${long}a`)), baseName(`${long}a`));
});
