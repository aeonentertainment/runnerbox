import { Line, LineChart, YAxis } from "recharts";
import { useDrawOnce } from "../hooks/useDrawOnce.ts";
import { formatDuration } from "../lib/format.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "./ui/chart.tsx";

const CONFIG = { ms: { label: "Took", color: "var(--foreground)" } } satisfies ChartConfig;

// How long each of a job's runs took, oldest to newest, on a scale from zero so a small change
// looks small.
export function Sparkline({ values }: { values: readonly number[] }) {
  const draw = useDrawOnce();
  if (values.length < 2) return null;
  return (
    <ChartContainer config={CONFIG} className="aspect-auto h-20 w-full">
      <LineChart data={values.map((ms) => ({ ms }))} margin={{ top: 6, right: 4, bottom: 2, left: 4 }}>
        <YAxis domain={[0, "dataMax"]} hide />
        <ChartTooltip isAnimationActive={false} content={<ChartTooltipContent hideLabel hideIndicator formatter={(value) => formatDuration(Number(value))} />} />
        <Line dataKey="ms" type="linear" stroke="var(--color-ms)" strokeWidth={1.5} dot={false} {...draw} />
      </LineChart>
    </ChartContainer>
  );
}
