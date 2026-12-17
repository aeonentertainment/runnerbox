import type { ReviewFinding } from "@runnerbox/contracts";
import type { CSSProperties, ReactNode } from "react";
import { SuggestedFix } from "./SuggestedFix.tsx";

const PRIORITY = { P1: ["Fix before merging", "text-destructive"], P2: ["Worth a look", "text-warning"] } as const;

// A finding beside the line it's about. Where the browser can anchor one element to another, the
// note sits level with `line` and under the note `above` it, whichever is lower; elsewhere, and
// where there's no room beside the diff, the notes follow each other in order (runnerbox.css).
export function MarginNote({ finding, line, name, above, onPoint, action }: { finding: ReviewFinding; line: string; name: string; above: string | undefined; onPoint: () => void; action: ReactNode }) {
  const [words, tone] = PRIORITY[finding.priority];
  return (
    <section className="margin-note enter flex flex-col gap-1" style={{ anchorName: name, "--note-line": line, "--note-above": above ?? "--none" } as CSSProperties} onPointerEnter={onPoint} onFocus={onPoint}>
      <p className={`font-medium text-xs ${tone}`}>
        {words} · line {finding.endLine}
      </p>
      <h3 className="font-semibold">{finding.title}</h3>
      <p className="text-muted-foreground">{finding.body}</p>
      {finding.rule ? <p className="text-muted-foreground">Rule: "{finding.rule}"</p> : null}
      <SuggestedFix finding={finding} />
      {action}
    </section>
  );
}
