import { useAtomValue } from "@effect/atom-react";
import type { InstallExplained } from "@runnerbox/contracts";
import { answerOf } from "../../lib/answer.ts";
import { formatDuration, formatMiB } from "../../lib/format.ts";
import { jobMemory } from "../../lib/jobMemory.ts";
import { runnerSamplesAtom } from "../../state/runners.ts";
import { ResourceChart } from "./ResourceChart.tsx";

// Room above the peak, so the curve never draws on the plot's top edge.
const HEADROOM = 1.08;

// What a running job's container uses now, and over the job so far once two of the minute samples
// have it. Where jobs aren't measured one by one, the machine's own reason stands in.
export function LiveMemory({ environmentId, install, runner, since, ranMs }: { readonly environmentId: string; readonly install: InstallExplained; readonly runner: { kind: string; slot: number }; readonly since: number; readonly ranMs: number }) {
  const samples = answerOf(useAtomValue(runnerSamplesAtom(environmentId))).data ?? [];
  const points = jobMemory(samples, install.install, runner, since);
  const reading = install.memory._tag === "reading" ? install.memory : null;
  const current = reading?.jobs.find((each) => each.kind === runner.kind && each.slot === runner.slot)?.memMiB ?? points.at(-1)?.value;
  if (current === undefined) {
    return <p className="text-muted-foreground">{reading?.unmeasured ?? (install.memory._tag === "none" ? install.memory.why : "No memory reading for this job yet.")}</p>;
  }
  const peak = Math.max(current, ...points.map((point) => point.value));
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="font-medium">
        Memory <span className="font-normal text-muted-foreground tabular-nums">{formatMiB(current)} now</span>
      </h3>
      {points.length >= 2 ? (
        <ResourceChart
          label="Memory the job's container has used so far"
          points={points}
          durationMs={Math.max(ranMs, points.at(-1)?.offsetMs ?? 0)}
          max={peak * HEADROOM}
          ticks={[0, peak / 2, peak]}
          limit={null}
          mark={null}
          format={formatMiB}
          describe={(offsetMs) => `${formatDuration(offsetMs)} in`}
          edges={["0s", "now"]}
        />
      ) : null}
    </section>
  );
}
