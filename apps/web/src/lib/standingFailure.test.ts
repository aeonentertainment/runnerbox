import assert from "node:assert/strict";
import { test } from "node:test";
import { standingFailure } from "./standingFailure.ts";

test("a failure stands only while the form holds what was tried: any edit, or switching how to connect, ends it", () => {
  const form = { mode: "ssh", host: "example.local", sshPort: "" };
  const failed = { form, why: "ssh-copy-id example.local" };
  assert.equal(standingFailure(failed, { ...form }), "ssh-copy-id example.local");
  assert.equal(standingFailure(failed, { ...form, host: "example-2.local" }), null);
  assert.equal(standingFailure(failed, { ...form, sshPort: "2222" }), null);
  assert.equal(standingFailure(failed, { ...form, mode: "direct" }), null);
  assert.equal(standingFailure(null, form), null);
});
