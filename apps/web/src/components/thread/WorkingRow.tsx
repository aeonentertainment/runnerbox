import { formatDuration } from "../../lib/format.ts";
import { tickText } from "../../lib/tickText.ts";

// While the agent works: what it's doing and for how long, as T3 Code's working row, in words
// rather than an animation. Between steps it's thinking, counted from its last step, which a model
// on the owner's own hardware may do for a minute or more; while its answer streams it's writing.
// Only the text changes, once a second.
export function WorkingRow({ since, stepSince, writing }: { since: string; stepSince: string | null; writing: boolean }) {
  const start = Date.parse(since);
  const step = stepSince === null ? start : Date.parse(stepSince);
  const words = (now: number) => {
    const total = formatDuration(Math.max(0, now - start));
    if (writing) return `Writing · ${total} in all`;
    const thinking = `Thinking, ${formatDuration(Math.max(0, now - step))}`;
    return stepSince === null ? thinking : `${thinking} · ${total} in all`;
  };
  return (
    <div className="border-b border-border/60 pt-1 pb-2">
      <div className="flex h-6 min-w-0 items-baseline gap-2 px-1 text-sm leading-relaxed text-muted-foreground tabular-nums">
        <span ref={tickText(words)} className="shrink-0 whitespace-nowrap tabular-nums" />
      </div>
    </div>
  );
}
