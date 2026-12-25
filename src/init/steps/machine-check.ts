import { formatSetup } from "../../setup/format-setup.ts";
import { fixesApply } from "../../setup/root-fixes.ts";
import { InitStop } from "../init-stop.ts";
import type { InitStep } from "../init-step.ts";
import { readMade } from "../made.ts";

// Reads the machine the way `runnerbox setup check` does, and stops at anything init can't fix.
export const machineCheck: InitStep = {
  id: "machine-check",
  title: "Check this machine",
  // Always read again: a fix or a reboot since the last run can change any of it.
  done: async () => false,
  run: async ({ checkMachine, prompter, paths }) => {
    const steps = await checkMachine();
    if (!fixesApply(steps)) throw new InitStop(`${formatSetup(steps)}\n\nrunnerbox init sets up Ubuntu 24.04 or newer on x86_64, and this machine isn't that.`);
    // Free disk is what a VM needs before it's made; once init made it, the VM has that space.
    const vmMade = (await readMade(paths.made)).vm?.state === "made";
    const failed = steps.flatMap((step) => step.checks).filter((check) => check.verdict === "failed" && !(vmMade && check.id === "disk-free"));
    if (failed.length > 0) throw new InitStop(`${formatSetup(steps)}\n\nFix what failed above, then run init again.`);
    // Advice only a person can act on, such as a BIOS setting, doesn't stop init.
    for (const check of steps.flatMap((step) => step.checks)) {
      if (check.verdict === "manual") prompter.say(`  note  ${check.title}: ${check.detail ?? ""}`);
    }
  },
};
