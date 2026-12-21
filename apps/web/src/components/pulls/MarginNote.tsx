import type { ReviewFinding } from "@runnerbox/contracts";
import type { CSSProperties, ReactNode } from "react";
import { priorityWords } from "../../lib/reviewWords.ts";
import { SuggestedFix } from "./SuggestedFix.tsx";

const TONE = { P1: "text-destructive", P2: "text-warning" } as const;

// A finding beside the line it's about. Where the browser can anchor one element to another, the
// note sits level with `line` and under the note `above` it, whichever is lower; elsewhere, and
// where there's no room beside the diff, the notes follow each other in order (runnerbox.css).
// `merged` when the review ran after its pull request merged.
export function MarginNote({ finding, merged, line, name, above, onPoint, action }: { finding: ReviewFinding; merged: boolean; line: string; name: string; above: string | undefined; onPoint: () => void; action: ReactNode }) {
  return (
    <section className="margin-note enter flex flex-col gap-1" style={{ anchorName: name, "--note-line": line, "--note-above": above ?? "--none" } as CSSProperties} onPointerEnter={onPoint} onFocus={onPoint}>
      <p className={`font-medium text-xs ${TONE[finding.priority]}`}>
        {priorityWords(finding.priority, merged)} · line {finding.endLine}
      </p>
      <h3 className="font-semibold">{finding.title}</h3>
      <p className="text-muted-foreground">{finding.body}</p>
      {finding.rule ? <p className="text-muted-foreground">Rule: "{finding.rule}"</p> : null}
      <SuggestedFix finding={finding} />
      {action}
    </section>
  );
}
