import { type RunningStep, stepLabel } from "@runnerbox/contracts";
import { Fragment } from "react";
import { formatDuration } from "../../lib/format.ts";
import { cn } from "../../lib/utils.ts";
import { StateMark } from "./StateMark.tsx";

// A running job's steps in order: how long each took, how long the one running has run of its
// usual time, and what the ones to come usually take. `now` is null once GitHub no longer lists the
// job as running, when the last step's clock has nothing to count to. Names are the repo's own
// text, shown as plain text.
export function LiveSteps({ steps, now }: { readonly steps: ReadonlyArray<RunningStep>; readonly now: number | null }) {
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5">
      {steps.map((step, index) => {
        const running = step.state === "running";
        const started = step.startedAt ? Date.parse(step.startedAt) : null;
        const ended = step.completedAt ? Date.parse(step.completedAt) : running ? now : null;
        const ranMs = started === null || ended === null ? null : Math.max(0, ended - started);
        return (
          <Fragment key={`${index}${step.name}`}>
            <StateMark state={step.state} />
            <span className={cn("truncate", running ? "font-medium" : step.state === "waiting" && "text-muted-foreground")}>{stepLabel(step.name)}</span>
            <span className={cn("text-right tabular-nums", !running && "text-muted-foreground")}>{ranMs === null ? "" : formatDuration(ranMs)}</span>
            <span className="text-muted-foreground tabular-nums">
              {step.usualMs === null ? "" : ranMs === null && (running || step.state === "waiting") ? `usually ${formatDuration(step.usualMs)}` : running ? `of ${formatDuration(step.usualMs)}` : ""}
            </span>
            {running && ranMs !== null && step.usualMs ? (
              <div className="col-start-2 -col-end-1 mb-1 h-[3px] bg-foreground/[0.08]">
                <div className="h-full bg-foreground" style={{ width: `${Math.min(1, ranMs / step.usualMs) * 100}%` }} />
              </div>
            ) : null}
          </Fragment>
        );
      })}
    </div>
  );
}
