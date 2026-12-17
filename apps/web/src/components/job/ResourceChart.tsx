import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, XAxis, YAxis } from "recharts";
import { useDrawOnce } from "../../hooks/useDrawOnce.ts";
import { formatDuration } from "../../lib/format.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart.tsx";

const CONFIG = { value: { color: "var(--foreground)" } } satisfies ChartConfig;

export type ChartPoint = { readonly offsetMs: number; readonly value: number };

type Props = {
  readonly label: string;
  readonly points: readonly ChartPoint[];
  readonly durationMs: number;
  readonly max: number;
  readonly ticks: readonly number[];
  // A dashed line at the kind's limit, labelled in text colour.
  readonly limit: { readonly value: number; readonly label: string } | null;
  // The step the sentence names, shaded, with where it starts under the axis.
  readonly mark: { readonly fromMs: number; readonly toMs: number; readonly label: string } | null;
  readonly format: (value: number) => string;
  // The tooltip's heading for a reading, such as "2m 10s in, Test" or a date.
  readonly describe: (offsetMs: number) => string;
  // Under the axis's two ends. A job's run starts at "0s" and ends at its length.
  readonly edges?: readonly [string, string];
};

// One series over one job: its readings as a line over a faint fill, with the limit dashed and the
// step that matters shaded.
export function ResourceChart({ label, points, durationMs, max, ticks, limit, mark, format, describe, edges = ["0s", formatDuration(durationMs)] }: Props) {
  const draw = useDrawOnce();
  return (
    <ChartContainer config={CONFIG} className="aspect-auto h-44 w-full" role="img" aria-label={label}>
      <AreaChart data={[...points]} margin={{ top: 14, right: 0, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="offsetMs" type="number" domain={[0, Math.max(durationMs, 1)]} ticks={[0, Math.max(durationMs, 1)]} interval={0} tickLine={false} axisLine={false} tickFormatter={(offsetMs: number) => edges[offsetMs === 0 ? 0 : 1]} />
        <YAxis width={48} domain={[0, max]} ticks={[...ticks]} tickLine={false} axisLine={false} tickFormatter={(value: number) => (value === 0 ? "0" : format(value))} />
        {mark ? <ReferenceArea x1={mark.fromMs} x2={Math.min(mark.toMs, durationMs)} fill="var(--foreground)" fillOpacity={0.06} label={{ value: mark.label, position: "insideTopLeft", fill: "var(--muted-foreground)", fontSize: 11 }} /> : null}
        <ChartTooltip isAnimationActive={false} content={<ChartTooltipContent hideIndicator labelFormatter={(_, payload) => describe(Number(payload[0]?.payload.offsetMs))} formatter={(value) => format(Number(value))} />} />
        <Area dataKey="value" type="linear" stroke="var(--color-value)" strokeWidth={1.75} fill="var(--color-value)" fillOpacity={0.08} {...draw} />
        {limit ? <ReferenceLine y={limit.value} stroke="var(--destructive)" strokeDasharray="4 4" label={{ value: limit.label, position: "insideBottomRight", fill: "var(--muted-foreground)", fontSize: 11 }} /> : null}
      </AreaChart>
    </ChartContainer>
  );
}
