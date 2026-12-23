import type { Failure } from "../lib/pairingFailure.ts";
import { cn } from "../lib/utils.ts";
import { CommandToCopy } from "./CommandToCopy.tsx";

// Why a pairing failed: the message, a line under it, a command to copy, and a line after it.
export function FailureText({ failure, className }: { failure: Failure; className?: string }) {
  return (
    <div role="alert" className={cn("flex flex-col gap-1.5", className)}>
      <p className="text-destructive">{failure.message}</p>
      {failure.detail ? <p className={cn("break-words text-muted-foreground text-xs", failure.mono && "font-mono")}>{failure.detail}</p> : null}
      {failure.command ? <CommandToCopy command={failure.command} name="the command" oneLine /> : null}
      {failure.after ? <p className="break-words text-muted-foreground text-xs">{failure.after}</p> : null}
    </div>
  );
}
