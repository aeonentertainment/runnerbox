import { useCopyToClipboard } from "../hooks/useCopyToClipboard.ts";
import { Button } from "./ui/button.tsx";

// The clipboard is only for secure contexts, which the desktop app's page isn't, so there the
// command is selected whole, by a click or by tabbing to it, to copy with the keyboard.
const CAN_COPY = typeof navigator !== "undefined" && "clipboard" in navigator;

// One shell command, to copy and paste on a machine. A long one wraps, so all of it shows. `name`
// says what it is, as "the install command", so each Copy button is told apart.
export function CommandToCopy({ command, name }: { command: string; name: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex max-w-full items-start gap-2 rounded-md bg-card py-1 pr-1 pl-3">
      <code
        tabIndex={0}
        onFocus={(event) => window.getSelection()?.selectAllChildren(event.currentTarget)}
        className="min-w-0 flex-1 select-all break-all rounded-sm py-1 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
