import type { Check } from "@runnerbox/contracts";
import { Check as Passed, Circle, Loader, type LucideIcon, Minus, X } from "lucide-react";
import { checkStateWords } from "../../lib/checkWords.ts";
import { cn } from "../../lib/utils.ts";

const MARK: Record<Check["state"], { readonly icon: LucideIcon; readonly tone: string }> = {
  passed: { icon: Passed, tone: "text-success" },
  failed: { icon: X, tone: "text-destructive" },
  running: { icon: Loader, tone: "text-foreground" },
  waiting: { icon: Circle, tone: "text-muted-foreground" },
  skipped: { icon: Minus, tone: "text-muted-foreground" },
  cancelled: { icon: Minus, tone: "text-muted-foreground" },
};

// A check's state as a mark, told by its shape as well as its colour.
export function CheckMark({ state }: { state: Check["state"] }) {
  const { icon: Mark, tone } = MARK[state];
  return <Mark className={cn("size-3.5 shrink-0", tone)} aria-label={checkStateWords[state]} />;
}
