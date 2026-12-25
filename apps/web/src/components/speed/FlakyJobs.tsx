import type { CiSummary } from "@runnerbox/contracts";
import { useState } from "react";
import { jobName } from "../../lib/format.ts";

// The jobs that failed and then passed on a retry of the same run, as `runnerbox report` counts
// them, each on its runner type and out of its runs, or a line that none did. The first SHOWN,
// with the rest a press away.
const SHOWN = 5;

export function FlakyJobs({ jobs }: { jobs: CiSummary["passedOnRetry"] }) {
  const [all, setAll] = useState(false);
  if (jobs.length === 0) return <p className="text-muted-foreground">No job failed and then passed on a retry in this time.</p>;
  return (
    <div className="flex max-w-xl flex-col">
      {(all ? jobs : jobs.slice(0, SHOWN)).map((job) => (
        <div key={`${job.workflow}\0${job.job}\0${job.runnerType}`} className="flex items-baseline justify-between gap-6 py-1">
          <span className="truncate">
            {jobName(job)} <span className="text-muted-foreground">{job.runnerType}</span>
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {job.passedOnRetry} of {job.ran} runs
          </span>
        </div>
      ))}
      {jobs.length > SHOWN ? (
        <button type="button" className="self-start pt-1 text-muted-foreground underline decoration-muted-foreground/40 underline-offset-4 hover:text-foreground" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${jobs.length}`}
        </button>
      ) : null}
    </div>
  );
}
