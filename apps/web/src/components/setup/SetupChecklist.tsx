import type { SetupCheck, SetupStep, SetupVerdict, UserFix } from "@runnerbox/contracts";
import { stepNote, VERDICT_WORDS } from "../../lib/setupWords.ts";
import { cn } from "../../lib/utils.ts";
import { CommandToCopy } from "../CommandToCopy.tsx";
import { SectionTitle } from "../runners/SectionTitle.tsx";

const TONE: Record<SetupVerdict, string> = { ok: "text-muted-foreground", fixable: "text-warning", manual: "text-foreground", skipped: "text-muted-foreground", failed: "text-destructive" };

// The server's setup report, step by step: each check's state, why it isn't ok, and what fixes
// it. Root fixes all go through the one admin command; a fix that runs as the owner has its own.
export function SetupChecklist({ steps, userFixes }: { steps: ReadonlyArray<SetupStep>; userFixes: ReadonlyArray<UserFix> }) {
  return (
    <div className="flex flex-col gap-7">
      {steps.map((step) => (
        <section key={step.id}>
          <SectionTitle note={stepNote(step.checks)}>{step.title}</SectionTitle>
          <ul className="flex flex-col gap-2.5">
            {step.checks.map((check) => (
              <CheckRow key={check.id} check={check} userFix={userFixes.find((fix) => fix.id === check.fix?.id) ?? null} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CheckRow({ check, userFix }: { check: SetupCheck; userFix: UserFix | null }) {
  const fixable = check.verdict === "fixable" && check.fix !== undefined;
  return (
    <li className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3">
      <span className={cn("font-mono text-xs leading-5", TONE[check.verdict])}>{VERDICT_WORDS[check.verdict]}</span>
      <div className="flex flex-col gap-1">
        <p className="leading-5">{check.title}</p>
        {check.detail && check.verdict !== "ok" ? <p className="text-muted-foreground text-xs leading-relaxed">{check.detail}</p> : null}
        {fixable && check.fix?.sudo ? <p className="text-muted-foreground text-xs">The admin command fixes this.</p> : null}
        {fixable && userFix ? (
          <div className="flex flex-col gap-1 pt-0.5">
            <p className="text-muted-foreground text-xs">Runs as you, with no password:</p>
            <CommandToCopy command={userFix.command} name={`the ${userFix.id} command`} />
          </div>
        ) : null}
      </div>
    </li>
  );
}
