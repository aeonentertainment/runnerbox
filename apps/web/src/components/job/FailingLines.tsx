import { stepLabel } from "@runnerbox/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";
import { answerOf } from "../../lib/answer.ts";
import { failingTail } from "../../lib/fixPrompt.ts";
import { cn } from "../../lib/utils.ts";
import { jobLogAtom } from "../../state/history.ts";
import { Reading } from "../Reading.tsx";
import { JobLog } from "./JobLogView.tsx";

type Job = { readonly environmentId: string; readonly repo: string; readonly jobId: number };

// A failed job's evidence: the end of the step that failed, read from GitHub as the page opens,
// with the failing line marked, and the whole log a press away. When the log can't be had it says
// why in one line.
export function FailingLines({ environmentId, repo, jobId }: Job) {
  const log = answerOf(useAtomValue(jobLogAtom({ environmentId, repo, jobId })));
  const [whole, setWhole] = useState(false);
  // The lines open scrolled to the marked one, a third of the way down, or to the end.
  const lines = useRef<HTMLDivElement>(null);
  const ready = log.data !== undefined;
  useEffect(() => {
    const box = lines.current;
    if (!ready || !box) return;
    const mark = box.querySelector<HTMLElement>('[aria-current="true"]');
    box.scrollTop = mark ? mark.offsetTop - box.clientHeight / 3 : box.scrollHeight;
  }, [ready]);
  if (log.error) return <Reading.Section heading="Log">{log.error instanceof Error ? log.error.message : "The log couldn't be read."}</Reading.Section>;
  if (log.data === undefined) return <Reading.Section heading="Log">Reading the log from GitHub.</Reading.Section>;
  const tail = failingTail(log.data);
  if (whole || tail === null) {
    return (
      <Reading.Section heading="Log">
        <JobLog log={log.data} />
      </Reading.Section>
    );
  }
  return (
    <Reading.Section heading="Where it failed">
      <p className="text-muted-foreground text-xs">{[tail.title && stepLabel(tail.title), `the last ${tail.lines.length} lines`].filter(Boolean).join(", ")}</p>
      <div
        ref={lines}
        tabIndex={0}
        className="relative mt-1.5 max-h-[16lh] overflow-auto rounded-sm py-1 font-mono text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        role="region"
        aria-label={`The last ${tail.lines.length} lines of the failing step`}
      >
        {tail.lines.map(({ text, number }) => {
          const marked = number === tail.marked;
          return (
            <div key={number} className="grid grid-cols-[7ch_minmax(0,1fr)] gap-2 whitespace-pre" aria-current={marked ? "true" : undefined}>
              <span className="select-none text-right text-muted-foreground tabular-nums">
                {marked ? <span className="text-destructive">› </span> : null}
                {marked ? <span className="sr-only">Failing line </span> : null}
                {number}
              </span>
              <span className={cn(marked ? "text-foreground" : "text-foreground/80")}>{text}</span>
            </div>
          );
        })}
      </div>
      <button type="button" onClick={() => setWhole(true)} className="mt-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        Show the whole log
      </button>
    </Reading.Section>
  );
}
