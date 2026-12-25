import type { InboxItem } from "@runnerbox/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Bar, BarChart, Cell, YAxis } from "recharts";
import { useDrawOnce } from "../../hooks/useDrawOnce.ts";
import { useRange } from "../../hooks/useRange.ts";
import { useRuns } from "../../hooks/useRuns.ts";
import { formatAge, formatDuration } from "../../lib/format.ts";
import { runHistory } from "../../lib/runHistory.ts";
import type { RootSearch } from "../../lib/search.ts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "../ui/chart.tsx";

const CONFIG = { ms: { label: "Took" } } satisfies ChartConfig;

// The last runs of an item's check as bars, each as tall as it took, failures in red and the
// machine's in amber, with the
// commit it stopped passing at named under its bar. Pressing a bar opens that run. Draws nothing for
// an item about no one check, or when none of its runs are in the range.
export function RunHistory({ item }: { item: InboxItem }) {
  const { days } = useRange();
  const navigate = useNavigate();
  const draw = useDrawOnce();
  const runs = useRuns(item.repo ?? undefined, days);
  const history = item.repo && runs.data ? runHistory(runs.data, item.evidence.attempts.map((attempt) => attempt.jobId)) : null;
  if (!history || history.bars.length < 3) return null;
  const { bars, brokeAt } = history;
  const broke = brokeAt === null ? undefined : bars[brokeAt]?.run.headSha?.slice(0, 7);
  const failed = bars.filter((bar) => bar.failed).length;
  const byMachine = bars.filter((bar) => bar.machine).length;
  // Says which runs it counts, so it never reads as a rival to the item's own count of its kind of failure.
  const told = `The last ${bars.length} runs on any branch${failed === 0 ? ", all passed" : `: ${failed} failed${byMachine > 0 ? `, ${byMachine} of them because of the machine` : ""}`}`;
  return (
    <figure>
      <ChartContainer config={CONFIG} className="aspect-auto h-16 w-full [&_.recharts-bar-rectangle]:cursor-pointer" role="img" aria-label={told}>
        <BarChart data={bars} margin={{ top: 0, right: 0, bottom: 0, left: 0 }} barCategoryGap={2}>
          <YAxis domain={[0, "dataMax"]} hide />
          <ChartTooltip
            cursor={false}
            isAnimationActive={false}
            content={<ChartTooltipContent hideIndicator labelFormatter={(_, payload) => `${payload[0]?.payload.machine ? "Failed because of the machine" : payload[0]?.payload.failed ? "Failed" : "Passed"} ${formatAge(payload[0]?.payload.run.startedAt)} ago`} formatter={(value, _name, bar) => `${formatDuration(Number(value))}${bar.payload.run.branch ? ` on ${bar.payload.run.branch}` : ""}`} />}
          />
          <Bar
            dataKey="ms"
            radius={[2, 2, 0, 0]}
            onClick={(_, index) => {
              const run = bars[index]?.run;
              if (run) void navigate({ to: "/runs/$jobId", params: { jobId: String(run.jobId) }, search: (previous: RootSearch) => ({ ...previous, repo: run.repo }) });
            }}
            {...draw}
          >
            {bars.map((bar) => (
              <Cell key={bar.run.jobId} fill={bar.machine ? "var(--warning)" : bar.failed ? "var(--destructive)" : "color-mix(in srgb, var(--foreground) 22%, transparent)"} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
      <figcaption className="relative min-h-5 pt-1 text-muted-foreground text-xs">
        {brokeAt !== null && broke ? (
          <span className="absolute max-w-full whitespace-nowrap" style={brokeAt / bars.length > 0.7 ? { right: 0 } : { left: `${(brokeAt / bars.length) * 100}%` }}>
            failing since <code className="font-mono text-foreground">{broke}</code>
          </span>
        ) : (
          <span>{told}</span>
        )}
      </figcaption>
    </figure>
  );
}
