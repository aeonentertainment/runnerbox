import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";

// runnerbox: T3 Chat's plan limits, subscription URL and upgrade copy are cut. A plan helps when the
// relay gives `plansUpTo`, and the caller says what pressing for it opens.

// Above this, one slot per tunnel is too thin to read, so the bar fills instead.
const MAX_SEGMENTS = 10;

/** "2 of 3 environments linked" with one bar slot per link. */
export function TunnelUsageMeter({
  used,
  limit,
  action,
  className,
}: {
  readonly used: number;
  readonly limit: number;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  const full = used >= limit;
  const fill = full ? "bg-warning" : "bg-foreground/72";
  return (
    <div className={cn("flex max-w-sm flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className={cn("tabular-nums", full ? "text-warning-foreground" : "text-foreground")}>
          {used} of {limit} environments linked
        </span>
        {action}
      </div>
      <div
        role="meter"
        aria-label="Runnerbox Connect environments linked"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        className="flex h-1.5 gap-1"
      >
        {limit <= MAX_SEGMENTS ? (
          Array.from({ length: limit }, (_, index) => (
            <span
              key={index}
              className={cn("flex-1 rounded-full", index < used ? fill : "bg-muted")}
            />
          ))
        ) : (
          <span className="flex-1 overflow-hidden rounded-full bg-muted">
            <span
              className={cn("block h-full rounded-full", fill)}
              style={{ width: `${Math.min(100, (used / limit) * 100)}%` }}
            />
          </span>
        )}
      </div>
    </div>
  );
}

// runnerbox: the words come from `limitAlertText`, for one owner and its cap, in place of T3 Chat's
// upgrade kinds, with one action.
/** Shown when an owner is at or past its cap, with a button where pressing for a plan works. */
export function TunnelLimitAlert({
  title,
  description,
  onPlans,
}: {
  readonly title: string;
  readonly description: string | null;
  readonly onPlans: (() => void) | null;
}) {
  const action = onPlans ? (
    <Button size="sm" onClick={onPlans}>
      See plans
    </Button>
  ) : null;
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>{title}</AlertTitle>
      {description === null ? null : <AlertDescription>{description}</AlertDescription>}
      {action ? <AlertAction>{action}</AlertAction> : null}
    </Alert>
  );
}
