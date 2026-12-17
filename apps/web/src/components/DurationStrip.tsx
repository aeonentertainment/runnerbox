import type { JobRun } from "@runnerbox/contracts";
import { Scatter, ScatterChart, XAxis, YAxis } from "recharts";
import { formatAge, formatDuration, jobName } from "../lib/format.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "./ui/chart.tsx";

const CONFIG = { took: { label: "Took" } } satisfies ChartConfig;
const DAY_MS = 24 * 60 * 60_000;
const color = (run: JobRun) => (run.conclusion === "failure" || run.conclusion === "timed_out" ? "var(--destructive)" : "var(--foreground)");

// Each job as a dot: across by when it started, up by how long it took. White ran and red failed.
// Pressing one picks it.
export function DurationStrip({ runs, days, onSelect }: { runs: readonly JobRun[]; days: number; onSelect: (id: number) => void }) {
  const now = Date.now();
  const points = runs.flatMap((run) => (run.durationMs !== null && run.startedAt !== null && run.runner !== null ? [{ at: Date.parse(run.startedAt), took: run.durationMs, run }] : []));
  const longest = Math.max(1, ...points.map((point) => point.took));
  return (
    <div>
      <ChartContainer config={CONFIG} className="aspect-auto h-24 w-full">
        <ScatterChart margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
          <XAxis dataKey="at" type="number" domain={[now - days * DAY_MS, now]} hide />
          <YAxis dataKey="took" type="number" domain={[0, longest]} hide />
          <ChartTooltip
            cursor={false}
            isAnimationActive={false}
            content={<ChartTooltipContent hideIndicator labelFormatter={(_, payload) => jobName(payload[0]?.payload.run)} formatter={(value, name, item) => (name === "took" ? `${formatDuration(Number(value))}, ${formatAge(item.payload.run.startedAt)} ago` : null)} />}
          />
          <Scatter name="took" data={points} isAnimationActive={false} className="cursor-pointer" onClick={(point) => onSelect(point.payload.run.jobId)} shape={({ cx = 0, cy = 0, payload }) => <circle cx={cx} cy={cy} r={2.5} fill={color(payload.run)} />} />
        </ScatterChart>
      </ChartContainer>
      <div className="flex justify-between text-muted-foreground text-xs">
        <span>{days}d ago</span>
        <span>how long each took, at most {formatDuration(longest)}</span>
        <span>now</span>
      </div>
    </div>
  );
}
