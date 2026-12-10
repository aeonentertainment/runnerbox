import assert from "node:assert/strict";
import { test } from "node:test";
import { fixFor } from "runnerbox/src/setup/fixes.ts";
import type { SetupStep } from "runnerbox/src/setup/setup-check.ts";
import { setupStatus } from "./setupStatus.ts";

const RUNNERBOX = { node: "/usr/bin/node", file: "/home/example/runnerbox.js", user: "example" };

const steps = (system: "ok" | "failed"): SetupStep[] => [
  {
    id: "machine",
    title: "Machine",
    checks: [
      { id: "system", title: "Ubuntu", verdict: system, detail: "This is Fedora 40." },
      { id: "linger", title: "Linger", verdict: "fixable", fix: fixFor("linger") },
      { id: "serve-release", title: "Serve", verdict: "fixable", fix: fixFor("serve-from-release") },
      // Neither a fix runnerbox has, nor one a passing check names, gets a command.
      { id: "forged", title: "Forged", verdict: "fixable", fix: { id: "x; touch /pwned", sudo: false } },
      { id: "sleep", title: "Never sleeps", verdict: "ok", fix: fixFor("mask-sleep") },
    ],
  },
];

test("a machine the fixes aren't written for gets the system check's reason and no commands", () => {
  assert.deepEqual(setupStatus(steps("failed"), RUNNERBOX), { _tag: "unsupported", detail: "This is Fedora 40." });
});

test("the page gets one root command and a command for each user fix a failing check names", () => {
  const status = setupStatus(steps("ok"), RUNNERBOX);
  assert.equal(status._tag, "checked");
  if (status._tag !== "checked") return;
  assert.equal(status.rootFixes?._tag, "command");
  assert.deepEqual(status.rootFixes?.fixes, ["linger"]);
  assert.deepEqual(status.userFixes, [{ id: "serve-from-release", command: "'/usr/bin/node' '/home/example/runnerbox.js' setup fix serve-from-release" }]);
});

test("a username the fixes refuse gets the reason in place of a root command, rather than failing the check", () => {
  const status = setupStatus(steps("ok"), { ...RUNNERBOX, user: "john.doe" });
  assert.equal(status._tag, "checked");
  if (status._tag !== "checked") return;
  assert.deepEqual(status.rootFixes, { _tag: "unavailable", reason: `"john.doe" isn't a username setup fixes can use, so run the fixes yourself.`, fixes: ["linger"] });
});
