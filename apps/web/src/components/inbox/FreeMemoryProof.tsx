import type { InboxItem, MachineSample } from "@runnerbox/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Area, AreaChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { useDrawOnce } from "../../hooks/useDrawOnce.ts";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { answerOf } from "../../lib/answer.ts";
import { formatMiB } from "../../lib/format.ts";
import { samplesAtom } from "../../state/speed.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart.tsx";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CONFIG = { free: { label: "Free", color: "var(--foreground)" } } satisfies ChartConfig;
// Room around the runs, and the least the chart spans, so a short failure still reads as a dip.
const MARGIN = 5 * MINUTE;
const LEAST = 30 * MINUTE;

const failed = (conclusion: string | null) => conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled";
const lowest = (samples: ReadonlyArray<MachineSample & { vm: NonNullable<MachineSample["vm"]> }>) => Math.min(...samples.map((sample) => sample.vm.availableMiB));

// The VM's free memory while the item's runs ran, with each failed run marked, on the machine that
// reported the item (read under its EnvironmentScope). Samples are a minute apart, so it's asked
// unthinned. Draws nothing when the machine kept no samples for that stretch.
export function FreeMemoryProof({ item }: { item: InboxItem }) {
  const draw = useDrawOnce();
  const runs = item.evidence.attempts.flatMap((attempt) => (attempt.startedAt ? [{ start: Date.parse(attempt.startedAt), end: Date.parse(attempt.startedAt) + (attempt.durationMs ?? 0), failed: failed(attempt.conclusion) }] : []));
  const end = Math.max(Date.parse(item.at), ...runs.map((run) => run.end)) + MARGIN;
  const start = Math.min(end - LEAST, ...runs.map((run) => run.start - MARGIN));
  const days = Math.min(90, Math.max(1, Math.ceil((Date.now() - start) / DAY)));
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const answer = answerOf(useAtomValue(samplesAtom({ environmentId, days, maxPoints: Math.min(5000, days * 1440) })));
  const inWindow = (answer.data ?? []).flatMap((sample) => {
    const time = Date.parse(sample.time);
    return sample.vm && time >= start && time <= end ? [{ ...sample, vm: sample.vm }] : [];
  });
  // The install the item names, or the one that ran lowest, when it names none.
  const byInstall = Map.groupBy(inWindow, (sample) => sample.install);
  const named = item.install ?? item.evidence.launcher[0]?.install;
  const install = named !== undefined && byInstall.has(named) ? named : [...byInstall].toSorted(([, a], [, b]) => lowest(a) - lowest(b))[0]?.[0];
  const samples = install === undefined ? [] : (byInstall.get(install) ?? []);
  if (samples.length < 2) return null;
  const total = Math.max(...samples.map((sample) => sample.vm.totalMiB));
  const minutes = Math.round((end - start) / MINUTE);
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="text-muted-foreground text-xs">
        Free memory on {install}, {minutes} minutes around the runs
      </figcaption>
      <ChartContainer config={CONFIG} className="aspect-auto h-28 w-full" role="img" aria-label={`Free memory fell to ${formatMiB(lowest(samples))} of ${formatMiB(total)}`}>
        <AreaChart data={samples.map((sample) => ({ at: Date.parse(sample.time), free: sample.vm.availableMiB }))} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
          <XAxis dataKey="at" type="number" domain={[start, end]} hide />
          <YAxis domain={[0, total]} hide />
          <ChartTooltip isAnimationActive={false} content={<ChartTooltipContent hideIndicator labelFormatter={(_, payload) => new Date(Number(payload[0]?.payload.at)).toLocaleTimeString()} formatter={(value) => `${formatMiB(Number(value))} free`} />} />
          <Area dataKey="free" type="linear" stroke="var(--color-free)" strokeWidth={1.5} fill="var(--color-free)" fillOpacity={0.08} {...draw} />
          {runs.filter((run) => run.failed).map((run) => (
            <ReferenceLine key={run.start} x={run.start} stroke="var(--destructive)" />
          ))}
        </AreaChart>
      </ChartContainer>
      <div className="text-muted-foreground text-xs">
        Lowest {formatMiB(lowest(samples))} of {formatMiB(total)}. <span className="text-destructive">Red</span> marks a run that failed.
      </div>
    </figure>
  );
}
