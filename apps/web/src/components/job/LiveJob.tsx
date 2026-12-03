import { opensInBrowser } from "@runnerbox/client-runtime";
import type { InstallExplained, RunnerTile, RunningJob } from "@runnerbox/contracts";
import { useNow } from "../../hooks/useNow.ts";
import { formatDuration, formatUsual } from "../../lib/format.ts";
import { LiveMemory } from "./LiveMemory.tsx";
import { LiveSteps } from "./LiveSteps.tsx";
import { StateMark } from "./StateMark.tsx";

// Less than this left of the usual time isn't worth saying.
const WORTH_SAYING_MS = 30_000;

export type JobPlace = { readonly environmentId: string; readonly machine: string; readonly install: InstallExplained; readonly tile: RunnerTile };

// One running job as GitHub tells it: how far along it is, its steps, its container's memory, and
// the other jobs of its run. `place` is the runner it's on, when the machine's answer has it.
// `stale` is null while the queue lists it as running; once it doesn't, it says why in a sentence,
// and what's shown is the last look. `open` are the jobs running on a machine here, which `onOpen`
// switches to.
export function LiveJob({ job, place, stale, open, onOpen }: { readonly job: RunningJob; readonly place: JobPlace | null; readonly stale: string | null; readonly open: ReadonlySet<number>; readonly onOpen: (jobId: number) => void }) {
  const listed = stale === null;
  const tick = useNow(listed ? 1000 : null);
  const since = Date.parse(job.since);
  const ranMs = Math.max(0, tick - since);
  const leftMs = job.usualMs === null ? 0 : job.usualMs - ranMs;
  const steps = job.steps ?? [];
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {listed ? (
          <span className="tabular-nums">
            {formatDuration(ranMs)}
            {job.usualMs === null ? null : (
              <span className="text-muted-foreground">
                {" "}
                of a usual {formatUsual(job.usualMs)}
                {leftMs >= WORTH_SAYING_MS ? `, about ${formatUsual(leftMs)} to go` : ""}
              </span>
            )}
          </span>
        ) : (
          <span>{stale}</span>
        )}
        {job.url && opensInBrowser(job.url) ? (
          <a href={job.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
            On GitHub
          </a>
        ) : null}
      </div>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {steps.length > 0 ? <LiveSteps steps={steps} now={listed ? tick : null} /> : <p className="text-muted-foreground">GitHub hasn't listed its steps yet.</p>}
        {place ? <LiveMemory environmentId={place.environmentId} install={place.install} runner={place.tile} since={since} ranMs={ranMs} /> : null}
      </div>
      {job.run && job.run.length > 1 ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
          {job.run.map((each) => {
            const label = (
              <>
                <StateMark state={each.state} /> {each.job}
              </>
            );
            if (each.jobId === job.jobId) return <span key={each.jobId} className="text-foreground">{label}</span>;
            if (!open.has(each.jobId)) return <span key={each.jobId}>{label}</span>;
            return (
              <button key={each.jobId} type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => onOpen(each.jobId)}>
                {label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
