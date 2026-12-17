import { Area, AreaChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { useDrawOnce } from "../../hooks/useDrawOnce.ts";
import type { FreeMemory } from "../../lib/freeMemory.ts";
import { formatMiB } from "../../lib/format.ts";
import { HOUR_MS } from "../../lib/laneHour.ts";
import { cn } from "../../lib/utils.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart.tsx";
import { laneHour, laneRow } from "./RunnerLanes.tsx";

const CONFIG = { availableMiB: { label: "Free", color: "var(--foreground)" } } satisfies ChartConfig;
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

// A machine's free memory on the same hour as its runners' lanes, so a runner that paused sits over
// the dip that paused it. The dashed line is where Runnerbox pauses runners.
export function FreeMemoryChart({ memory, now }: { memory: FreeMemory; now: number }) {
  const { points, totalMiB, floorMiB } = memory;
  const draw = useDrawOnce();
  const free = points.at(-1)?.availableMiB ?? 0;
  const low = floorMiB !== null && free < floorMiB;
  return (
    <div className={cn(laneRow, "pt-2")}>
      <span className="truncate text-muted-foreground">memory</span>
      <ChartContainer config={CONFIG} className={cn("aspect-auto h-16 min-w-0", laneHour)}>
        <AreaChart data={[...points]} margin={{ top: 2, right: 0, bottom: 0, left: 0 }} accessibilityLayer>
          <XAxis dataKey="at" type="number" domain={[now - HOUR_MS, now]} allowDataOverflow hide />
          <YAxis domain={[0, totalMiB]} hide />
          <ChartTooltip
            isAnimationActive={false}
            content={<ChartTooltipContent hideIndicator labelFormatter={(_, payload) => clock(Number(payload[0]?.payload.at))} formatter={(value) => `${formatMiB(Number(value))} free of ${formatMiB(totalMiB)}`} />}
          />
          <Area dataKey="availableMiB" type="linear" stroke="var(--color-availableMiB)" strokeWidth={1.5} fill="var(--color-availableMiB)" fillOpacity={0.08} {...draw} />
          {floorMiB !== null ? <ReferenceLine y={floorMiB} stroke="var(--warning)" strokeDasharray="4 4" /> : null}
        </AreaChart>
      </ChartContainer>
      <span className={low ? "text-warning" : "text-muted-foreground"}>
        {formatMiB(free)} free
        {floorMiB !== null ? `, pauses below ${formatMiB(floorMiB)}` : ""}
      </span>
    </div>
  );
}
