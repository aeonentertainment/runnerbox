import type { RunnerTile, RunningJob } from "@runnerbox/contracts";
import { useOpenJob } from "../../hooks/useOpenJob.ts";
import { formatDuration, formatUsual } from "../../lib/format.ts";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip.tsx";

const WORDS: Record<RunnerTile["state"], readonly [words: string, tone: string]> = {
  running: ["running a job", "text-foreground"],
  maybe_running: ["ready or busy", "text-muted-foreground"],
  ready: ["ready", "text-muted-foreground"],
  stepped_aside: ["paused, low memory", "text-warning"],
  starting: ["starting", "text-muted-foreground"],
  retrying: ["failing to start", "text-destructive"],
  stopped: ["stopped", "text-muted-foreground"],
};

// What a runner is doing now, at the end of its lane: its job and how long it's been at it, beside
// the usual time, or its state, with the machine's reason behind it. `job` is what GitHub says it
// runs; with it, the words open that job.
export function RunnerNow({ tile, job, now }: { tile: RunnerTile; job: RunningJob | undefined; now: number }) {
  const { open } = useOpenJob();
  if (tile.state === "running") {
    const jobId = job?.jobId;
    const words = (
      <>
        <span className="min-w-0 truncate font-medium">{job?.job ?? tile.job ?? WORDS.running[0]}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {formatDuration(Math.max(0, now - Date.parse(job?.since ?? tile.since)))}
          {job?.usualMs ? ` of ${formatUsual(job.usualMs)}` : ""}
        </span>
      </>
    );
    const row = "flex min-w-0 items-baseline justify-between gap-2";
    return jobId === undefined ? (
      <span className={row}>{words}</span>
    ) : (
      <button type="button" className={`${row} rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring`} onClick={() => open(jobId)}>
        {words}
      </button>
    );
  }
  const [words, tone] = WORDS[tile.state];
  if (tile.why === null) return <span className={`truncate ${tone}`}>{words}</span>;
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className={`truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring ${tone}`} />}>{words}</TooltipTrigger>
      <TooltipPopup side="top">{tile.why}</TooltipPopup>
    </Tooltip>
  );
}
