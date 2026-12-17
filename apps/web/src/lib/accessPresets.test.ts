import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL_SCOPES } from "@runnerbox/contracts";
import { accessWords } from "./accessPresets.ts";

test("a session that can do more than read is never called look only", () => {
  assert.equal(accessWords(["history:read", "runners:read"]).short, "Look only");
  assert.equal(accessWords(["history:read", "runners:read", "access:write"]).short, "3 of 7 permissions");
  assert.equal(accessWords(ALL_SCOPES).short, "Everything");
  assert.equal(accessWords(["runners:read", "history:read"]).each, "Read job history and see runners");
});
