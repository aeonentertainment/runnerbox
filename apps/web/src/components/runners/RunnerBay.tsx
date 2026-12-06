import type { RunnerTile, RunningJob } from "@runnerbox/contracts";
import type { CSSProperties } from "react";
import type { BaySize } from "../../lib/baySize.ts";
import { type BayState, bayWords } from "../../lib/bayWords.ts";
import { formatDuration, formatUsual } from "../../lib/format.ts";
import { READY_OR_RUNNING, runnerPhase } from "../../lib/runnerWords.ts";
import { cn } from "../../lib/utils.ts";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip.tsx";
import { STEPPED_ASIDE_STRIPES } from "./steppedAside.ts";

type Look = { readonly square: string; readonly tone: string; readonly style?: CSSProperties };

// How each state draws its square, so every state reads by shape or pattern and by its word
// (bayWords), never by colour alone.
const LOOK: Record<BayState, Look> = {
  running: { square: "bg-foreground/85", tone: "text-foreground" },
  maybe_running: { square: "bg-foreground/30", tone: "text-muted-foreground" },
  ready: { square: "bg-foreground/[0.06]", tone: "text-muted-foreground" },
  stepped_aside: { square: "bg-foreground/[0.04]", tone: "text-warning", style: STEPPED_ASIDE_STRIPES },
  starting: { square: "border border-dashed border-foreground/25", tone: "text-muted-foreground" },
  retrying: { square: "border border-destructive/70", tone: "text-destructive" },
  stopped: { square: "border border-foreground/15", tone: "text-muted-foreground" },
  last_seen: { square: "ring-1 ring-inset ring-foreground/[0.16]", tone: "text-muted-foreground" },
};

// A pull request ("#482") is short enough to show whole; a branch name truncates once the
// repository has up to half the line.
const SHORT_REF = /^#\d+$/;

const SIZE = {
  regular: { label: "mt-2", first: "text-[13px] leading-[18px]", rest: "text-xs leading-4" },
  compact: { label: "mt-1.5", first: "text-xs leading-4", rest: "text-[11px] leading-[14px]" },
} as const;

// Work and waiting on memory are worth timing; the rest just are.
const TIMED = new Set<RunnerTile["state"]>(["running", "stepped_aside"]);

// One runner as a rounded square with a label under it. A running square fills from the bottom
// toward its job's usual time, or is full when there is none. `job` is what GitHub says this
// runner runs; with it the bay opens that job, outlined while `open`. `lastSeen` draws the
// machine's last look as hairlines. Hovering or focusing says what it's doing and, when the machine
// gave one, why.
export function RunnerBay({ tile, job, now, size, lastSeen, open, onOpen }: { tile: RunnerTile; job: RunningJob | undefined; now: number; size: BaySize; lastSeen: boolean; open: boolean; onOpen: (jobId: number) => void }) {
  const state = lastSeen ? "last_seen" : tile.state;
  const look = LOOK[state];
  const word = bayWords(state, size);
  const text = SIZE[size];
  const compact = size === "compact";
  const runner = `${tile.kind} ${tile.slot}`;
  const ranMs = job ? Math.max(0, now - Date.parse(job.since)) : Math.max(0, now - Date.parse(tile.since));
  const time = formatDuration(ranMs);
  const filled = job?.usualMs ? Math.min(1, ranMs / job.usualMs) : 1;
  const usual = job?.usualMs && !compact ? formatUsual(job.usualMs) : null;
  const ref = job?.ref && !compact ? job.ref : null;
  const branch = ref !== null && !SHORT_REF.test(ref);
  const running = !lastSeen && tile.state === "running";
  const jobId = job?.jobId;
  const words = tile.state === "maybe_running" ? READY_OR_RUNNING : runnerPhase(tile.phase, tile.job);
  const said = `${lastSeen ? "Last seen: " : ""}${words.text}${job ? ` on ${job.repo}${job.ref ? ` ${job.ref}` : ""}` : ""}, ${runner}${tile.why ? `. ${tile.why}` : ""}`;
  const square = (
    <div
      className={cn(
        "flex aspect-square w-full flex-col justify-end overflow-hidden rounded-[25%] outline-offset-2",
        running ? "bg-foreground/[0.06]" : look.square,
        jobId !== undefined && "group-hover:outline group-hover:outline-foreground/50",
        "group-focus-visible:outline group-focus-visible:outline-foreground",
        open && "outline outline-foreground",
      )}
      style={running ? undefined : look.style}
    >
      {running ? <div className="bg-foreground/85" style={{ height: `${filled * 100}%` }} /> : null}
    </div>
  );
  const label = running ? (
    <>
      <span className={cn("truncate font-medium", text.first)}>{job?.job ?? tile.job ?? word.wider}</span>
      <span className={cn("flex min-w-0 gap-1 overflow-hidden whitespace-nowrap text-muted-foreground", text.rest)}>
        <span className={cn("min-w-0 truncate", branch && "max-w-1/2 flex-none")}>{job ? job.repo.split("/")[1] : runner}</span>
        {ref ? (
          <span className={branch ? "min-w-0 truncate" : "flex-none"} title={ref}>
            {ref}
          </span>
        ) : null}
      </span>
      <span className={cn("truncate font-medium tabular-nums", text.rest)}>
        {time}
        {usual ? <span className="font-normal text-muted-foreground"> of {usual}</span> : null}
      </span>
    </>
  ) : (
    <>
      <span className={cn("truncate font-medium", text.first, look.tone)}>
        {word.phone === word.wider ? (
          word.phone
        ) : (
          <>
            <span className="sm:hidden">{word.phone}</span>
            <span className="hidden sm:inline">{word.wider}</span>
          </>
        )}
      </span>
      <span className={cn("truncate text-muted-foreground", text.rest)}>
        {runner}
        {!lastSeen && !compact && TIMED.has(tile.state) ? <span className="tabular-nums"> {time}</span> : null}
      </span>
    </>
  );
  const body = (
    <>
      {square}
      <span className={cn("flex min-w-0 flex-col", text.label)}>{label}</span>
    </>
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          jobId === undefined || !job ? (
            // An offline machine's bays say only "last seen", so what each was doing must be reachable here.
            lastSeen ? <div role="group" tabIndex={0} aria-label={said} className="group flex min-w-0 flex-col outline-none" /> : <div className="flex min-w-0 flex-col" />
          ) : (
            <button type="button" aria-label={`${job.job}, ${job.repo}${job.ref ? ` ${job.ref}` : ""}, ${time}${job.usualMs ? ` of ${formatUsual(job.usualMs)}` : ""}`} className="group flex min-w-0 flex-col text-left outline-none" onClick={() => onOpen(jobId)} />
          )
        }
      >
        {body}
      </TooltipTrigger>
      <TooltipPopup side="top">{said}</TooltipPopup>
    </Tooltip>
  );
}
