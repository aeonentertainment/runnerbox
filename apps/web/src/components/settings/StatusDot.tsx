import { cn } from "../../lib/utils.ts";

// Green ready, red trouble, grey for nothing set up yet, which isn't trouble.
export const StatusDot = ({ available, idle = false }: { available: boolean; idle?: boolean }) => (
  <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", available ? "bg-success" : idle ? "bg-muted-foreground/60" : "bg-destructive")} />
);
