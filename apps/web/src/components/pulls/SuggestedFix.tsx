import type { ReviewFinding } from "@runnerbox/contracts";
import { Check, Copy } from "lucide-react";
import { CAN_COPY, useCopyToClipboard } from "../../hooks/useCopyToClipboard.ts";
import { cn } from "../../lib/utils.ts";
import { Button } from "../ui/button.tsx";

// The lines a finding would put in place of the ones it points at, the changed ones marked. Shown
// without the indentation they share, to fit a margin, and copied with it. It's the reviewer's code,
// which a pull request can steer, so it's only ever text to read and copy. `copyable` false leaves
// out its copy button, on its corner, for a finding that isn't the selected one.
export function SuggestedFix({ finding, copyable = true }: { finding: ReviewFinding; copyable?: boolean }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { replacement } = finding;
  if (replacement === undefined) return null;
  const lines = replacement.split("\n");
  const indent = Math.min(...lines.filter((line) => line.trim() !== "").map((line) => line.length - line.trimStart().length));
  const before = new Set(finding.code.map(({ text }) => text));
  return (
    <div className="flex flex-col gap-1.5 pt-1.5">
      <p className="text-muted-foreground text-xs">Suggested</p>
      <div className="relative">
        {CAN_COPY && copyable ? (
          <Button size="icon-xs" variant="ghost-muted" className="absolute top-0 right-0" aria-label={isCopied ? "Copied the suggested lines" : "Copy the suggested lines"} title={isCopied ? "Copied" : "Copy"} onClick={() => copyToClipboard(replacement)}>
            {isCopied ? <Check /> : <Copy />}
          </Button>
        ) : null}
        <pre className="whitespace-pre-wrap break-words pr-7 font-mono text-xs leading-relaxed">
          {lines.map((line, index) => (
            <span key={index} className={cn("block px-1.5", before.has(line) ? "text-muted-foreground" : "rounded-xs bg-success/15")}>
              {line.slice(indent) || " "}
            </span>
          ))}
        </pre>
      </div>
    </div>
  );
}
