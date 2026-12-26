import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { shellQuote } from "../launcher/docker-command.ts";
import { FIXES, fixFor } from "./fixes.ts";
import { fixCommand, fixesApply, neededRootFixes, rootFixesScript } from "./root-fixes.ts";
import type { SetupStep } from "./setup-check.ts";

const STEPS: SetupStep[] = [
  {
    id: "vm-tools",
    title: "VM tools",
    checks: [
      { id: "linger", title: "Linger", verdict: "fixable", detail: "$(reboot)", fix: fixFor("linger") },
      { id: "packages", title: "Packages", verdict: "fixable", detail: "Missing `id`.", fix: fixFor("vm-tools") },
      { id: "groups", title: "Groups", verdict: "fixable", fix: fixFor("vm-tools") },
      // A fix only an ok or manual check names is not needed.
      { id: "pool", title: "Pool", verdict: "ok", fix: fixFor("storage-pool") },
    ],
  },
  {
    id: "machine",
    title: "Machine",
    checks: [
      { id: "system", title: "Ubuntu", verdict: "ok" },
      { id: "sleep", title: "Never sleeps", verdict: "fixable", fix: fixFor("mask-sleep") },
      { id: "forged", title: "Forged", verdict: "fixable", fix: { id: "x; touch /pwned", sudo: true } },
      { id: "serve-release", title: "Serve", verdict: "fixable", fix: fixFor("serve-from-release") },
    ],
  },
];

test("the root script is the header and each needed root fix, named then its fixed lines, once each, in FIXES' order", () => {
  const ids = neededRootFixes(STEPS);
  // The pool's fix comes with the VM tools', though the pool check passed: one that can't read
  // libvirt yet can't tell, and the fix checks first.
  assert.deepEqual(ids, ["mask-sleep", "vm-tools", "storage-pool", "linger"]);
  assert.deepEqual(neededRootFixes(STEPS.toReversed()), ids);
  const script = rootFixesScript(ids, "owner");
  const body = (id: keyof typeof FIXES) => `echo ${shellQuote(`${id}: ${FIXES[id].title}`)}\n${FIXES[id].script("owner")}\n`;
  assert.equal(script, `#!/bin/bash\nset -euo pipefail\nexport LC_ALL=C\n${body("mask-sleep")}${body("vm-tools")}${body("storage-pool")}${body("linger")}`);
  execFileSync("bash", ["-n"], { input: script });
  for (const outside of ["$(reboot)", "touch /pwned", "Missing", "serve-from-release"]) assert.ok(!script.includes(outside), outside);
});

test("fixes apply only where the system check passed", () => {
  assert.ok(fixesApply(STEPS));
  const elsewhere = STEPS.map((step) => ({ ...step, checks: step.checks.map((check) => (check.id === "system" ? { ...check, verdict: "failed" as const } : check)) }));
  assert.ok(!fixesApply(elsewhere));
});

test("a fix's command passes node and runnerbox.js to the shell as one argument each, whatever they hold", () => {
  const command = fixCommand("/opt/my node/bin/node", "/home/example/it's $HOME/runnerbox.js", "--needed");
  const argv = execFileSync("bash", ["-c", `printf '%s\\n' ${command}`], { encoding: "utf8" });
  assert.equal(argv, "/opt/my node/bin/node\n/home/example/it's $HOME/runnerbox.js\nsetup\nfix\n--needed\n");
});
