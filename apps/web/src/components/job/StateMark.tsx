import type { RunningState } from "@runnerbox/contracts";

const MARK = {
  waiting: ["○", "text-muted-foreground/60", "waiting"],
  running: ["●", "text-foreground", "running"],
  passed: ["✓", "text-success", "passed"],
  failed: ["✕", "text-destructive", "failed"],
  other: ["–", "text-muted-foreground", "skipped or cancelled"],
} as const satisfies Record<RunningState, readonly [string, string, string]>;

// Where a job or a step stands, as one mark.
export function StateMark({ state }: { readonly state: RunningState }) {
  const [mark, tone, word] = MARK[state];
  return (
    <span className={tone} role="img" aria-label={word}>
      {mark}
    </span>
  );
}
