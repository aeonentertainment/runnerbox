import type { MachineSetupStatus, RootFixes } from "@runnerbox/contracts";
import { isFixId, isFixUser, unfitUser, USER_FIXES, type ScriptFixId } from "runnerbox/src/setup/fixes.ts";
import { fixCommand, fixesApply, neededRootFixes, rootFixesScript } from "runnerbox/src/setup/root-fixes.ts";
import { isReady } from "runnerbox/src/setup/check-machine.ts";
import type { SetupStep } from "runnerbox/src/setup/setup-check.ts";

// How this runnerbox is started from a shell: its node and its runnerbox.js, or src/main.ts in a checkout.
export type Runnerbox = { readonly node: string; readonly file: string; readonly user: string };

// The check as the app shows it, with the commands that fix what it found. Every command and
// script comes from the core's fixed fixes and this process's own paths, never from a client.
export function setupStatus(steps: SetupStep[], runnerbox: Runnerbox): MachineSetupStatus {
  if (!fixesApply(steps)) {
    const system = steps.flatMap((step) => step.checks).find((check) => check.id === "system");
    return { _tag: "unsupported", detail: system?.detail ?? "Setup checks are written for Ubuntu 24.04 or newer on x86_64." };
  }
  const userFixIds = new Set(steps.flatMap((step) => step.checks.flatMap((check) => (check.verdict === "fixable" && check.fix && !check.fix.sudo ? [check.fix.id] : []))));
  return {
    _tag: "checked",
    report: { ready: isReady(steps), steps },
    rootFixes: rootFixes(neededRootFixes(steps), runnerbox),
    userFixes: Object.keys(USER_FIXES)
      .filter(isFixId)
      .filter((id) => userFixIds.has(id))
      .map((id) => ({ id, command: fixCommand(runnerbox.node, runnerbox.file, id) })),
  };
}

// A username the fixes refuse would only fail the command, so the page says why instead.
function rootFixes(fixes: ScriptFixId[], runnerbox: Runnerbox): RootFixes | null {
  if (fixes.length === 0) return null;
  if (!isFixUser(runnerbox.user)) return { _tag: "unavailable", reason: unfitUser(runnerbox.user), fixes };
  return { _tag: "command", command: fixCommand(runnerbox.node, runnerbox.file, "--needed"), script: rootFixesScript(fixes, runnerbox.user), fixes };
}

// A Mac runs jobs on its own OS, so none of the checks, which are for a VM's Ubuntu host, apply.
export const ON_A_MAC: MachineSetupStatus = {
  _tag: "unsupported",
  detail: "This is a Mac. The setup check is for Ubuntu hosts that run jobs in a VM. A Mac's runners are set up in a terminal with runnerbox host render.",
};
