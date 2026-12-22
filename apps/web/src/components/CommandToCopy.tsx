import { CAN_COPY, useCopyToClipboard } from "../hooks/useCopyToClipboard.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

// One shell command, to copy and paste on a machine. A long one wraps, so all of it shows, or with
// `oneLine` stays on one line that scrolls sideways, as a terminal would show it. `name` says what
// it is, as "the install command", so each Copy button is told apart. The command is also selected
// whole by a click or by tabbing to it, the one way to copy where the page can't.
export function CommandToCopy({ command, name, oneLine = false }: { command: string; name: string; oneLine?: boolean }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className={cn("flex max-w-full gap-2 rounded-md bg-card py-1 pr-1 pl-3", oneLine ? "items-center" : "items-start")}>
      <code
        tabIndex={0}
        onFocus={(event) => window.getSelection()?.selectAllChildren(event.currentTarget)}
        className={cn(
          "min-w-0 flex-1 select-all rounded-sm py-1 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring",
          oneLine ? "overflow-x-auto whitespace-pre" : "break-all",
        )}
      >
        {command}
      </code>
      {CAN_COPY ? (
        <Button variant="ghost-muted" size="xs" aria-label={`Copy ${name}`} onClick={() => copyToClipboard(command, undefined)}>
          {isCopied ? "Copied" : "Copy"}
        </Button>
      ) : null}
    </div>
  );
}
