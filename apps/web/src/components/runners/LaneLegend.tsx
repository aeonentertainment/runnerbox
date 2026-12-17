import { STEPPED_ASIDE_STRIPES } from "./steppedAside.ts";

const KEYS = [
  ["running", "bg-foreground"],
  ["passed", "bg-foreground/20"],
  ["failed", "bg-destructive"],
] as const;

// What each colour on the lanes is.
export function LaneLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
      {KEYS.map(([words, colour]) => (
        <span key={words} className="flex items-center gap-1.5">
          <span className={`size-2.5 rounded-[2px] ${colour}`} />
          {words}
        </span>
      ))}
      <span className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-[2px]" style={STEPPED_ASIDE_STRIPES} />
        paused for memory
      </span>
    </div>
  );
}
