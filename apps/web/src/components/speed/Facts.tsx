import { formatDuration } from "../../lib/format.ts";
import { hours, share } from "./words.ts";

type Props = {
  // With no machine of their own, jobs and failures take the place of where the time went, which
  // the lead already says.
  readonly own: boolean;
  readonly jobs: number | null;
  readonly failed: number | null;
  // From job history, so they cover the same jobs and can be compared: on runnerbox's runners, on
  // GitHub's, and on any other, such as a rented one, which isn't the owner's machine. Null until it's read.
  readonly ownMs: number | null;
  readonly githubMs: number | null;
  readonly otherMs: number;
  readonly typicalJobMs: number | null;
  readonly typicalWaitMs: number | null;
};

// The totals under the savings figure: where jobs ran, and how long a typical one took and waited.
export function Facts({ own, jobs, failed, ownMs, githubMs, otherMs, typicalJobMs, typicalWaitMs }: Props) {
  const allMs = (ownMs ?? 0) + (githubMs ?? 0) + otherMs;
  const fact = (label: string, value: string, note?: string) => (
    <div className="flex min-w-0 flex-col">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-2xl font-medium">{value}</span>
      {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
    </div>
  );
  return (
    <div className="grid grid-cols-2 gap-x-8 gap-y-4 min-[720px]:grid-cols-4">
      {own ? fact("On your machines", ownMs === null ? "-" : hours(ownMs), ownMs !== null && allMs > 0 ? `${share(ownMs, allMs)} of all job time` : undefined) : fact("Jobs", jobs === null ? "-" : jobs.toLocaleString())}
      {own ? fact("On GitHub's", githubMs === null ? "-" : hours(githubMs), otherMs > 0 ? `and ${hours(otherMs)} on other runners` : undefined) : fact("Failed", failed === null ? "-" : failed.toLocaleString(), jobs ? `${share(failed ?? 0, jobs)} of jobs` : undefined)}
      {fact("Typical job", formatDuration(typicalJobMs))}
      {fact("Typical wait", formatDuration(typicalWaitMs), "for a runner")}
    </div>
  );
}
