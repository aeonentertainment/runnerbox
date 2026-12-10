import assert from "node:assert/strict";
import { test } from "node:test";
import type { SetupCheck } from "@runnerbox/contracts";
import { stepNote } from "./setupWords.ts";

const check = (verdict: SetupCheck["verdict"]): SetupCheck => ({ id: verdict, title: verdict, verdict });

test("a step's note names what needs someone first, and otherwise what's ok or skipped", () => {
  assert.equal(stepNote([check("ok"), check("fixable"), check("manual"), check("failed")]), "1 failed, 1 to fix, 1 note");
  assert.equal(stepNote([check("ok"), check("ok"), check("skipped")]), "2 ok, 1 skipped");
  assert.equal(stepNote([check("skipped"), check("skipped")]), "2 skipped");
});
