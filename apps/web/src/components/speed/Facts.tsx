import { formatDuration } from "../../lib/format.ts";
import { hours } from "./words.ts";

type Props = {
  // With no machine of their own, jobs and failures take the place of where the time went, which
  // the lead already says.
  readonly own: boolean;
  readonly jobs: number | null;
  readonly failed: number | null;
  // Both from job history, so they cover the same jobs and can be compared. Null until it's read.
  readonly ownMs: number | null;
  readonly githubMs: number | null;
  readonly typicalJobMs: number | null;
  readonly typicalWaitMs: number | null;
};

// The totals under the savings figure: where jobs ran, and how long a typical one took and waited.
export function Facts({ own, jobs, failed, ownMs, githubMs, typicalJobMs, typicalWaitMs }: Props) {
  const allMs = (ownMs ?? 0) + (githubMs ?? 0);
  const fact = (label: string, value: string, note?: string) => (
    <div className="flex min-w-0 flex-col">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-2xl font-medium">{value}</span>
      {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-x-8 gap-y-4 min-[720px]:grid-cols-4">
      {own ? fact("On your machines", ownMs === null ? "-" : hours(ownMs), ownMs !== null && allMs > 0 ? `${Math.round((ownMs / allMs) * 100)}% of all job time` : undefined) : fact("Jobs", jobs === null ? "-" : jobs.toLocaleString())}
      {own ? fact("On GitHub's", githubMs === null ? "-" : hours(githubMs)) : fact("Failed", failed === null ? "-" : failed.toLocaleString(), jobs ? `${Math.round(((failed ?? 0) / jobs) * 100)}% of jobs` : undefined)}
      {fact("Typical job", formatDuration(typicalJobMs))}
      {fact("Typical wait", formatDuration(typicalWaitMs), "for a runner")}
    </div>
  );
}
