import { useCopyToClipboard } from "../hooks/useCopyToClipboard.ts";
import { Button } from "./ui/button.tsx";

// The clipboard is only for secure contexts, which the desktop app's page isn't, so there the
// command is selected whole by a click instead.
const CAN_COPY = typeof navigator !== "undefined" && "clipboard" in navigator;

// One shell command, to copy and paste on a machine. A long one wraps, so all of it shows.
export function CommandToCopy({ command }: { command: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex max-w-full items-start gap-2 rounded-md bg-card py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 select-all break-all py-1 font-mono text-xs leading-relaxed">{command}</code>
      {CAN_COPY ? (
        <Button variant="ghost-muted" size="xs" onClick={() => copyToClipboard(command, undefined)}>
          {isCopied ? "Copied" : "Copy"}
        </Button>
      ) : null}
    </div>
  );
}
