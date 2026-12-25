import type { RunningJob } from "@runnerbox/contracts";
import { baseNotes } from "../../lib/baseNotes.ts";
import { busyShare } from "../../lib/laneHour.ts";
import { machineTrouble } from "../../lib/machineTrouble.ts";
import type { RunnerMachine } from "../../state/runnerMachines.ts";
import { ImageFacts } from "../ImageFacts.tsx";
import { FreeMemoryChart } from "./FreeMemoryChart.tsx";
import { MachineGhost } from "./MachineGhost.tsx";
import { RunnerLanes } from "./RunnerLanes.tsx";
import { SectionTitle } from "./SectionTitle.tsx";

const TONE = { bad: "text-destructive", waiting: "text-warning", quiet: "text-muted-foreground" } as const;

// One machine's last hour: its runners as lanes over its free memory, or why it's stopped, then
// each kind's image, under a line for any of runnerbox's base images that isn't current. `running` is what GitHub says its runners run. `onPick` narrows the page to it.
export function MachineSection({ machine, running, onPick }: { machine: RunnerMachine; running: ReadonlyArray<RunningJob>; onPick: (() => void) | null }) {
  const { install, now } = machine;
  const trouble = install ? machineTrouble(install, machine.connection) : null;
  const title = onPick ? (
    <button type="button" className="underline-offset-4 hover:underline" onClick={onPick}>
      {machine.name}
    </button>
  ) : (
    machine.name
  );
  return (
    <section>
      <SectionTitle note={trouble?.note ?? (install ? `busy ${Math.round(busyShare(install.lanes, now) * 100)}% of the hour` : undefined)} noteClassName={trouble ? TONE[trouble.tone] : undefined}>
        {title}
      </SectionTitle>
      {install ? (
        <div className="flex flex-col gap-4">
          {trouble?.why ? <p>{trouble.why}</p> : null}
          <RunnerLanes machine={machine} install={install} running={running}>
            {machine.memory ? <FreeMemoryChart memory={machine.memory} now={now} /> : null}
          </RunnerLanes>
          {install.memory._tag === "none" ? <p className="text-muted-foreground text-xs">{install.memory.why}</p> : null}
          {baseNotes(machine.live?.bases ?? []).map((note) => (
            <p key={note.name} className={`text-xs ${note.tone === "warning" ? "text-warning" : "text-muted-foreground"}`}>
              {note.text}
            </p>
          ))}
          <div className="grid gap-x-10 text-xs md:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]">
            {machine.live?.kinds.map((kind, _, kinds) => (
              <ImageFacts key={kind.name} kind={kind} now={now} typicalBuildMs={machine.typicalBuildMs(kind.name)} named={kinds.length > 1} />
            ))}
          </div>
        </div>
      ) : machine.note ? (
        <p className="text-muted-foreground">{machine.note}</p>
      ) : (
        <MachineGhost />
      )}
    </section>
  );
}
