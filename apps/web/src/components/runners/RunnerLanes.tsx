import type { InstallExplained, RunningJob } from "@runnerbox/contracts";
import type { ReactNode } from "react";
import { lastSeen } from "../../lib/lastSeen.ts";
import { cn } from "../../lib/utils.ts";
import type { RunnerMachine } from "../../state/runnerMachines.ts";
import { LaneSpan } from "./LaneSpan.tsx";
import { RunnerNow } from "./RunnerNow.tsx";

// The columns every row on a machine's hour shares: its name, the hour, then now. Where there's no
// room for three, the hour goes under the other two.
export const laneRow = "grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 @lg/lanes:grid-cols-[4.5rem_minmax(0,1fr)_11.5rem]";
export const laneHour = "@max-lg/lanes:order-last @max-lg/lanes:col-span-2";

const QUARTERS = ["an hour ago", "45 min", "30 min", "15 min", "now"];

// Each runner on one machine as a lane of its last hour, ending in what it's doing now. The hour is
// measured back from the moment the machine's server wrote it. `running` is what GitHub says its
// runners run. `children` are more rows on the same hour, such as its free memory. A machine seen
// only as it last reported has no now column and isn't dimmed, which would take its words below
// AA contrast: its title and the page's headline say when that was.
export function RunnerLanes({ machine, install, running, children }: { machine: RunnerMachine; install: InstallExplained; running: ReadonlyArray<RunningJob>; children?: ReactNode }) {
  const { now } = machine;
  const seen = lastSeen(machine);
  return (
    <div className="@container/lanes flex flex-col gap-1 text-xs @max-lg/lanes:gap-2">
      {install.runners.map((tile) => {
        const lane = install.lanes.find((each) => each.kind === tile.kind && each.slot === tile.slot);
        const job = !seen && tile.runner ? running.find((each) => each.runner === tile.runner) : undefined;
        return (
          <div key={`${tile.kind}-${tile.slot}`} className={laneRow}>
            <span className="truncate text-muted-foreground">
              {tile.kind} {tile.slot}
            </span>
            <span className={cn("relative h-6 rounded-[3px] bg-foreground/[0.03]", laneHour)}>
              {lane?.spans.map((span) => (
                <LaneSpan key={`${span.start}-${span.state}`} span={span} now={now} />
              ))}
            </span>
            {seen ? <span /> : <RunnerNow tile={tile} job={job} now={now} />}
          </div>
        );
      })}
      {children}
      <div className={laneRow} aria-hidden>
        <span className="@max-lg/lanes:hidden" />
        <span className={cn("flex justify-between whitespace-nowrap text-[11px] text-muted-foreground", laneHour)}>
          {QUARTERS.map((words, index) => (
            <span key={words} className={index % 2 ? "@max-lg/lanes:hidden" : undefined}>
              {words}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}
