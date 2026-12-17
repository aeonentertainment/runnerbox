import type { MachineSample } from "@runnerbox/contracts";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { useDrawOnce } from "../hooks/useDrawOnce.ts";
import { formatMiB } from "../lib/format.ts";
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "./ui/chart.tsx";

const CONFIG = { free: { label: "Free", color: "var(--foreground)" }, swap: { label: "Swap in use", color: "var(--warning)" } } satisfies ChartConfig;
const DAY_MS = 24 * 60 * 60_000;

// One install's VM over the range: memory free and swap in use, both against the VM's total, so a
// free line near the bottom is a machine near its end.
export function HeadroomChart({ samples, days }: { samples: readonly MachineSample[]; days: number }) {
  const draw = useDrawOnce();
  const points = samples.flatMap(({ time, vm }) => (vm ? [{ at: Date.parse(time), free: vm.availableMiB, swap: vm.swapUsedMiB, total: vm.totalMiB }] : []));
  if (points.length < 2) return <p className="text-muted-foreground">No VM samples in this range.</p>;
  const total = Math.max(...points.map((point) => point.total));
  const now = Date.now();
  const lowest = points.reduce((low, point) => (point.free < low.free ? point : low));
  return (
    <div>
      <ChartContainer config={CONFIG} className="aspect-auto h-44 w-full">
        <LineChart data={points} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="at" type="number" domain={[now - days * DAY_MS, now]} hide />
          <YAxis width={48} domain={[0, total]} ticks={[0, total / 2, total]} tickLine={false} axisLine={false} tickFormatter={(mib: number) => (mib === 0 ? "0" : formatMiB(mib))} />
          <ChartTooltip
            isAnimationActive={false}
            content={<ChartTooltipContent labelFormatter={(_, payload) => new Date(Number(payload[0]?.payload.at)).toLocaleString()} formatter={(value, name) => `${formatMiB(Number(value))} ${name === "swap" ? "swap in use" : "free"}`} />}
          />
          <ChartLegend verticalAlign="top" content={<ChartLegendContent className="justify-start" />} />
          <Line dataKey="free" type="linear" stroke="var(--color-free)" strokeWidth={1.5} dot={false} {...draw} />
          <Line dataKey="swap" type="linear" stroke="var(--color-swap)" strokeWidth={1.5} dot={false} {...draw} />
        </LineChart>
      </ChartContainer>
      <p className="text-right text-muted-foreground">
        lowest {formatMiB(lowest.free)} at {new Date(lowest.at).toLocaleString()}
      </p>
    </div>
  );
}
