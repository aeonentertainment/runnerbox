import { formatDuration } from "../../lib/format.ts";
import { tickText } from "../../lib/tickText.ts";

// While the agent works: for how long since its last step and in all, as T3 Code's working row, in
// words rather than an animation. "Working" covers what can't be told apart from here: a model
// thinking, loading, waiting in its server's queue, or a tool running. Once its answer streams it's
// writing. Only the text changes, once a second, both counts from the same tick.
export function WorkingRow({ since, stepSince, writing }: { since: string; stepSince: string | null; writing: boolean }) {
  const start = Date.parse(since);
  const step = stepSince === null ? start : Date.parse(stepSince);
  const words = (now: number) => {
    const total = formatDuration(Math.max(0, now - start));
    if (writing) return `Writing · ${total} in all`;
    const working = `Working, ${formatDuration(Math.max(0, now - step))}`;
    return stepSince === null ? working : `${working} · ${total} in all`;
  };
  return (
    <div className="border-b border-border/60 pt-1 pb-2">
      <div className="flex h-6 min-w-0 items-baseline gap-2 px-1 text-sm leading-relaxed text-muted-foreground tabular-nums">
        <span ref={tickText(words)} className="shrink-0 whitespace-nowrap tabular-nums" />
      </div>
    </div>
  );
}
