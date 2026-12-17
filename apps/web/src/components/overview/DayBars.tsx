import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useDrawOnce } from "../../hooks/useDrawOnce.ts";
import { dayName } from "../../lib/chartScale.ts";
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "../ui/chart.tsx";

// `color` is any CSS colour, a theme variable included. `key` names it in the chart's data.
type Series = { readonly key: string; readonly label: string; readonly color: string; readonly values: ReadonlyArray<number> };

// Counts per day as stacked bars, the first series at the bottom: a day with none has no bar, so
// the chart never suggests a count between two days.
export function DayBars({ days, series, label }: { days: ReadonlyArray<string>; series: ReadonlyArray<Series>; label: string }) {
  const draw = useDrawOnce();
  const config: ChartConfig = Object.fromEntries(series.map((each) => [each.key, { label: each.label, color: each.color }]));
  const data = days.map((day, index) => ({ day, ...Object.fromEntries(series.map((each) => [each.key, each.values[index] ?? 0])) }));
  return (
    <ChartContainer config={config} className="aspect-auto h-52 w-full" role="img" aria-label={label}>
      <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} maxBarSize={36}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} tickFormatter={dayName} />
        <YAxis width={32} tickLine={false} axisLine={false} allowDecimals={false} tickCount={4} />
        <ChartTooltip cursor={{ fill: "var(--accent)", stroke: "none" }} isAnimationActive={false} content={<ChartTooltipContent labelFormatter={(_, payload) => dayName(String(payload[0]?.payload.day))} />} />
        <ChartLegend verticalAlign="top" align="left" content={<ChartLegendContent className="justify-start" />} />
        {series.map((each, index) => (
          <Bar key={each.key} dataKey={each.key} stackId="day" fill={`var(--color-${each.key})`} radius={index === series.length - 1 ? [3, 3, 0, 0] : 0} {...draw} />
        ))}
      </BarChart>
    </ChartContainer>
  );
}
