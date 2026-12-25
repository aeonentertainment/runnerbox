import { shellQuote } from "../launcher/docker-command.ts";
import { FIXES, fixBody, type FixId, isScriptFix, SCRIPT_HEADER, type ScriptFixId } from "./fixes.ts";
import type { SetupStep } from "./setup-check.ts";

// Fixes are written for the system the check's first step requires. Elsewhere, such as on a Mac,
// a check can read as fixable for a fix that would only fail there.
export const fixesApply = (steps: ReadonlyArray<SetupStep>) => steps.some((step) => step.checks.some((check) => check.id === "system" && check.verdict === "ok"));

// The root fixes a check names, each once, in FIXES' order whatever order the checks came in.
// Only a fix id counts, and only one FIXES has, so nothing else in a report can reach root.
export function neededRootFixes(steps: ReadonlyArray<SetupStep>): ScriptFixId[] {
  const named = new Set(steps.flatMap((step) => step.checks.flatMap((check) => (check.verdict === "fixable" && check.fix ? [check.fix.id] : []))));
  // A login that can't read libvirt yet can't tell whether its pool is there; the pool's fix checks
  // first, so it comes along whenever the VM tools are being fixed.
  if (named.has("vm-tools")) named.add("storage-pool");
  return Object.keys(FIXES)
    .filter(isScriptFix)
    .filter((id) => FIXES[id].sudo && named.has(id));
}

// Every fix in `ids` as one script for a single sudo: the header once, then each fix's fixed lines
// after an echo naming it, so a fix that stops the script is named above its error. Each fix is
// safe to run again, so the whole script is too.
export const rootFixesScript = (ids: ReadonlyArray<ScriptFixId>, user: string) =>
  SCRIPT_HEADER + ids.map((id) => `echo ${shellQuote(`${id}: ${FIXES[id].title}`)}\n${fixBody(id, user)}`).join("");

// What a person pastes on the machine to run a fix, or every needed root fix, with this runnerbox.
export const fixCommand = (node: string, file: string, fix: FixId | "--needed") => `${shellQuote(node)} ${shellQuote(file)} setup fix ${fix}`;
