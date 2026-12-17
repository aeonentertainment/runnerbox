import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { useDrawOnce } from "../../hooks/useDrawOnce.ts";
import { dayName, durationUnit, niceTicks } from "../../lib/chartScale.ts";
import { formatDuration } from "../../lib/format.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart.tsx";

type Props = { readonly days: ReadonlyArray<string>; readonly values: ReadonlyArray<number | null>; readonly usual: number | null; readonly name: string; readonly label: string };

// A typical duration per day, broken where a day had nothing to time, with the usual level dashed.
export function DayLine({ days, values, usual, name, label }: Props) {
  const draw = useDrawOnce();
  const config = { ms: { label: name, color: "var(--foreground)" } } satisfies ChartConfig;
  const longest = Math.max(...values.map((value) => value ?? 0), usual ?? 0);
  const unit = durationUnit(longest);
  const ticks = niceTicks(longest / unit.ms).map((tick) => tick * unit.ms);
  return (
    <ChartContainer config={config} className="aspect-auto h-44 w-full" role="img" aria-label={label}>
      <LineChart data={days.map((day, index) => ({ day, ms: values[index] ?? null }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} tickFormatter={dayName} padding={{ left: 12, right: 12 }} />
        <YAxis width={32} tickLine={false} axisLine={false} ticks={ticks} domain={[0, ticks.at(-1) ?? 1]} tickFormatter={(ms: number) => `${ms / unit.ms}${unit.suffix}`} />
        <ChartTooltip isAnimationActive={false} content={<ChartTooltipContent hideIndicator labelFormatter={(_, payload) => dayName(String(payload[0]?.payload.day))} formatter={(value) => formatDuration(Number(value))} />} />
        {usual !== null ? <ReferenceLine y={usual} stroke="var(--muted-foreground)" strokeDasharray="4 4" /> : null}
        <Line dataKey="ms" type="linear" stroke="var(--color-ms)" strokeWidth={2} dot={{ r: 2.5, fill: "var(--color-ms)" }} activeDot={{ r: 4 }} {...draw} />
      </LineChart>
    </ChartContainer>
  );
}
