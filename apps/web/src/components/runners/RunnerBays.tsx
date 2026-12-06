import type { RunnerTile, RunningJob } from "@runnerbox/contracts";
import { useOpenJob } from "../../hooks/useOpenJob.ts";
import type { BaySize } from "../../lib/baySize.ts";
import { cn } from "../../lib/utils.ts";
import { RunnerBay } from "./RunnerBay.tsx";

// Fixed tracks, so bays line up at one size across every machine on the page; four equal columns on a phone.
const GRID: Record<BaySize, string> = {
  regular: "gap-x-2.5 gap-y-3.5 sm:grid-cols-[repeat(auto-fill,96px)] sm:gap-x-3",
  compact: "gap-x-2.5 gap-y-3.5 sm:grid-cols-[repeat(auto-fill,64px)] sm:gap-y-3",
};

// Every runner on one machine as a bay. `running` is what GitHub says its runners run, which
// matches each running bay with its job; a bay whose job GitHub names opens it in the page's
// LiveJobDialog. `size` is the page's, from `baySize`. `lastSeen` draws an offline machine's last look.
export function RunnerBays({ runners, running = [], now, size, lastSeen = false }: { runners: ReadonlyArray<RunnerTile>; running?: ReadonlyArray<RunningJob>; now: number; size: BaySize; lastSeen?: boolean }) {
  const opened = useOpenJob();
  return (
    <div className={cn("grid grid-cols-4", GRID[size])}>
      {runners.map((tile) => {
        const job = !lastSeen && tile.state === "running" && tile.runner ? running.find((each) => each.runner === tile.runner) : undefined;
        return (
          <RunnerBay
            key={`${tile.kind}-${tile.slot}`}
            tile={tile}
            job={job}
            now={now}
            size={size}
            lastSeen={lastSeen}
            open={job?.jobId !== undefined && job.jobId === opened.jobId}
            onOpen={opened.open}
          />
        );
      })}
    </div>
  );
}
