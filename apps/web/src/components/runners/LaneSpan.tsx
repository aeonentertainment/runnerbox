import type { LaneState, RunnerLane, SlotPhase } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { formatDuration } from "../../lib/format.ts";
import { inHour, type SpanLook, spanLook } from "../../lib/laneHour.ts";
import { runnerPhase } from "../../lib/runnerWords.ts";
import type { RootSearch } from "../../lib/search.ts";
import { cn } from "../../lib/utils.ts";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip.tsx";
import { STEPPED_ASIDE_STRIPES } from "./steppedAside.ts";

const LOOK: Record<SpanLook, string> = {
  running: "inset-y-0 bg-foreground px-1.5 text-background",
  finished: "inset-y-0 bg-foreground/20 px-1.5 text-foreground/80",
  failed: "inset-y-0 bg-destructive px-1.5 text-background",
  stepped_aside: "inset-y-0",
  ready: "top-1/2 h-px bg-foreground/20",
  failed_start: "inset-y-0 bg-destructive",
};
// A span's words are its runner's, for the phase it was in.
const PHASE: Record<Exclude<LaneState, "failed_start" | "job">, SlotPhase> = { stepped_aside: "waiting", ready: "registered" };

function said(span: RunnerLane["spans"][number], look: SpanLook) {
  if (span.state === "failed_start") return "stopped before taking a job";
  const took = formatDuration(Date.parse(span.end) - Date.parse(span.start));
  if (span.state !== "job") return `${runnerPhase(PHASE[span.state]).text}, ${took}`;
  const job = span.job ?? "a job";
  return look === "running" ? `running ${job}, ${took} in` : `${job} ${look === "failed" ? "failed after" : "took"} ${took}`;
}

// One stretch of a runner's hour. A finished job opens its run. A job's own name shows where its
// block has room; the words behind every block are in its tooltip.
export function LaneSpan({ span, now }: { span: RunnerLane["spans"][number]; now: number }) {
  const look = spanLook(span, now);
  const start = inHour(span.start, now);
  const words = said(span, look);
  const props = {
    className: cn("absolute overflow-hidden whitespace-nowrap rounded-[3px] text-[11px] leading-6 outline-offset-1 focus-visible:outline-2 focus-visible:outline-ring", LOOK[look], span.run && "hover:brightness-125"),
    style: {
      left: `${start * 100}%`,
      // A failed start lasts seconds, so it's a mark where it began.
      width: span.state === "failed_start" ? "2px" : `max(2px, calc(${(inHour(span.end, now) - start) * 100}% - 1px))`,
      ...(span.state === "stepped_aside" ? STEPPED_ASIDE_STRIPES : {}),
    } satisfies CSSProperties,
    "aria-label": words,
  };
  const { run } = span;
  return (
    <Tooltip>
      <TooltipTrigger render={run ? <Link to="/runs/$jobId" params={{ jobId: String(run.jobId) }} search={(previous: RootSearch) => ({ ...previous, repo: run.repo })} {...props} /> : <span role="img" {...props} />}>
        {span.job?.split(" / ").at(-1)}
      </TooltipTrigger>
      <TooltipPopup side="top">{words}</TooltipPopup>
    </Tooltip>
  );
}
