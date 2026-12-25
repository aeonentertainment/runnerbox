import type { flakyJobs } from "./flakyJobs.ts";

// The jobs that failed and then passed on a retry, each with how many of its runs did, or a line
// that none did.
export function FlakyJobs({ jobs }: { jobs: ReturnType<typeof flakyJobs> }) {
  if (jobs.length === 0) return <p className="text-muted-foreground">No job failed and then passed on a retry in this time.</p>;
  return (
    <div className="flex max-w-xl flex-col">
      {jobs.map((job) => (
        <div key={job.name} className="flex items-baseline justify-between gap-6 py-1">
          <span className="truncate">{job.name}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {job.flaky} of {job.runs} runs
          </span>
        </div>
      ))}
    </div>
  );
}
