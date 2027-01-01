import type { ReviewFinding } from "@runnerbox/contracts";
import type { ReactNode } from "react";
import { priorityWords } from "../../lib/reviewWords.ts";
import { cn } from "../../lib/utils.ts";
import { SuggestedFix } from "./SuggestedFix.tsx";

const TONE = { P1: "text-destructive", P2: "text-warning" } as const;
const MARK = { P1: "border-destructive", P2: "border-warning" } as const;

// One finding where the code is: how much it matters, what goes wrong, the case that shows it when
// the reviewer named one, and the lines that would fix it. `where` says where it is when that isn't
// the line just above, such as a line outside the change or one from an earlier commit. The
// selected one is marked and holds its actions as buttons (`actions`); the others keep them as
// quiet links that show on hover or focus, so many findings don't make a wall of buttons. Pressing
// one selects it. `merged` when the review ran after its pull request merged.
export function InlineFinding({ id, finding, merged, where, selected, onSelect, code, actions }: {
  id: string;
  finding: ReviewFinding;
  merged: boolean;
  where: string;
  selected: boolean;
  onSelect: () => void;
  // Its own lines, for a finding told away from the diff.
  code: boolean;
  actions: ReactNode;
}) {
  return (
    // A press anywhere on it selects it; from the keyboard, J and K on the review around it do.
    <section
      id={id}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn("group/finding flex scroll-mt-24 flex-col gap-1 border-l-2 bg-background py-2.5 pr-4 pl-3 font-sans text-[13.5px] leading-normal", selected ? MARK[finding.priority] : "border-transparent")}
    >
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className={cn("shrink-0 font-semibold", TONE[finding.priority])}>{priorityWords(finding.priority, merged)}</span>
        <h3 className="min-w-0 font-semibold">{finding.title}</h3>
        <span className="ms-auto shrink-0 text-muted-foreground text-xs max-sm:ms-0 max-sm:basis-full">{where}</span>
      </div>
      <p className="max-w-[86ch] text-muted-foreground">{finding.body}</p>
      {finding.shows ? (
        <p className="max-w-[86ch] text-muted-foreground">
          <b className="font-medium text-foreground">Shows when</b> {finding.shows}
        </p>
      ) : null}
      {finding.rule ? <p className="max-w-[86ch] text-muted-foreground">Rule: "{finding.rule}"</p> : null}
      {finding.issue ? (
        <p className="max-w-[86ch] text-muted-foreground">
          Asked in #{finding.issue.number}: "{finding.issue.quote}"
        </p>
      ) : null}
      {code && finding.code.length > 0 ? (
        <pre className="mt-1 max-w-[680px] overflow-x-auto rounded-md bg-surface px-3 py-2 font-mono text-xs leading-relaxed">
          {finding.code.map(({ line, text }) => (
            <div key={line}>
              <span className="mr-2.5 inline-block min-w-7 select-none text-right text-muted-foreground tabular-nums">{line}</span>
              {text}
            </div>
          ))}
        </pre>
      ) : null}
      <SuggestedFix finding={finding} copyable={selected} />
      <div className={cn("flex-wrap items-center gap-1.5 pt-1", selected ? "flex" : "hidden group-focus-within/finding:flex group-hover/finding:flex")}>{actions}</div>
    </section>
  );
}
