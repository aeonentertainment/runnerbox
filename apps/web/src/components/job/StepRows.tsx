import { type PlacedStep, stepLabel } from "@runnerbox/contracts";
import { formatDuration } from "../../lib/format.ts";
import { cn } from "../../lib/utils.ts";
import { CheckMark } from "../pulls/CheckMark.tsx";

// A job's steps one under another, each placed where it ran and as long as it took, so the one that
// took the time stands out. A step the logs can't place starts where the one before it ended. The
// step `marked` names is bright, and a failed one is in the failure colour.
export function StepRows({ steps, marked }: { readonly steps: readonly PlacedStep[]; readonly marked: string | null }) {
  const placed = steps.reduce<Array<PlacedStep & { readonly start: number; readonly took: number }>>((before, step) => {
    if (!step.ms) return before;
    const last = before.at(-1);
    return [...before, { ...step, start: step.offsetMs ?? (last ? last.start + last.took : 0), took: step.ms }];
  }, []);
  if (placed.length === 0) return null;
  const total = Math.max(...placed.map((step) => step.start + step.took));
  return (
    <ol className="flex flex-col gap-1 text-xs">
      {placed.map((step) => {
        const failed = step.conclusion === "failure";
        return (
          <li key={`${step.start}${step.name}`} className="grid h-6 grid-cols-[0.875rem_minmax(0,9rem)_minmax(0,1fr)_3.5rem] items-center gap-x-2.5">
            <CheckMark state={failed ? "failed" : step.conclusion === "success" ? "passed" : "skipped"} />
            <span className="truncate" title={stepLabel(step.name)}>
              {stepLabel(step.name)}
            </span>
            <span className="relative h-3.5">
              <span
                className={cn("absolute inset-y-0 min-w-0.5 rounded-[3px]", failed ? "bg-destructive" : step.name === marked ? "bg-foreground" : "bg-foreground/25")}
                style={{ left: `${(step.start / total) * 100}%`, width: `${(step.took / total) * 100}%` }}
              />
            </span>
            <span className="text-right text-muted-foreground tabular-nums">{formatDuration(step.took)}</span>
          </li>
        );
      })}
    </ol>
  );
}
