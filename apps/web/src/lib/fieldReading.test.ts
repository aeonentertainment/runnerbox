import assert from "node:assert/strict";
import { test } from "node:test";
import { readField } from "./fieldReading.ts";
import { optionsAfterFailure, planSsh } from "./sshPlan.ts";

const DESKTOP = { ssh: true, thisMachine: true, hosted: false };

test("a chosen SSH reading holds for its text, so Enter in the options retries that host with them, and lapses when the text changes", () => {
  const chosen = { text: "buildserverexample01", host: "buildserverexample01", name: "buildserverexample01", sshPort: null };
  const held = readField("buildserverexample01", DESKTOP, [], chosen);
  assert.deepEqual(held, { kind: "ssh", host: "buildserverexample01", name: "buildserverexample01", sshPort: null });
  const options = { ...optionsAfterFailure({ kind: "ssh", host: "buildserverexample01", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" }), sshPort: "2222" };
  assert.ok(held.kind === "ssh");
  assert.deepEqual(planSsh(held, options), { route: { kind: "ssh", host: "buildserverexample01", sshPort: 2222, remotePort: 4517, serverCommand: "runnerbox" }, code: null });
  // Changed by one character, or with no choice made, the text is read afresh.
  assert.deepEqual(readField("buildserverexample02", DESKTOP, [], chosen), { kind: "code", code: "BUILD-SERVE-REXAM-PLE02", orHost: "buildserverexample02" });
  assert.equal(readField("buildserverexample01", DESKTOP, [], null).kind, "code");
});

test("a host picked from its row stays a host even when its name reads as a code", () => {
  const chosen = { text: "ABCDE-FGHJK-LMNPQ-RSTUV", host: "ABCDE-FGHJK-LMNPQ-RSTUV", name: "ABCDE-FGHJK-LMNPQ-RSTUV", sshPort: null };
  assert.equal(readField("ABCDE-FGHJK-LMNPQ-RSTUV", DESKTOP, ["ABCDE-FGHJK-LMNPQ-RSTUV"], chosen).kind, "ssh");
});
