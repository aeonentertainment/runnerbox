import type { SetupCheck, SetupReport, SetupVerdict } from "@runnerbox/contracts";

// Each check's state in one short word, as `runnerbox setup check` prints it.
export const VERDICT_WORDS: Record<SetupVerdict, string> = { ok: "ok", fixable: "fix", manual: "note", skipped: "skip", failed: "failed" };

// A step's state on its title's line: what needs someone, or else how many are ok or skipped.
export function stepNote(checks: ReadonlyArray<SetupCheck>) {
  const count = (verdict: SetupVerdict) => checks.filter((check) => check.verdict === verdict).length;
  const words = (parts: ReadonlyArray<readonly [number, string]>) => parts.filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`);
  const open = words([
    [count("failed"), "failed"],
    [count("fixable"), "to fix"],
    [count("manual"), count("manual") === 1 ? "note" : "notes"],
  ]);
  return (open.length > 0 ? open : words([[count("ok"), "ok"], [count("skipped"), "skipped"]])).join(", ");
}

// The page's first line.
export function setupHeadline(report: SetupReport) {
  if (report.ready) return "This machine is ready to host runnerbox's VM.";
  const open = report.steps.flatMap((step) => step.checks).filter((check) => check.verdict === "fixable" || check.verdict === "failed").length;
  return `${open} ${open === 1 ? "check stands" : "checks stand"} between this machine and hosting runnerbox's VM.`;
}
