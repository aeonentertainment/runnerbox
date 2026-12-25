import type { JobRun } from "@runnerbox/contracts";

const SHOWN = 26;
const FAILED = new Set(["failure", "timed_out"]);

// One check's newest finished runs, oldest first, from a repository's runs, found by any run of it.
// `machine` marks a failure the machine, not the code, caused.
// `brokeAt` is where it stopped passing on that run's branch: the first of the failures the branch
// ends on, once there are two and a pass before them. One failure at the end may be chance, and
// another branch's failures say nothing about this one.
export function runHistory(runs: ReadonlyArray<JobRun>, jobIds: ReadonlyArray<number>) {
  const known = runs.find((run) => jobIds.includes(run.jobId));
  if (!known) return null;
  const bars = runs
    .filter((run) => run.repo === known.repo && run.workflow === known.workflow && run.job === known.job && run.startedAt !== null)
    .flatMap((run) =>
      run.durationMs !== null && (run.conclusion === "success" || FAILED.has(run.conclusion ?? "")) ? [{ run, ms: run.durationMs, failed: run.conclusion !== "success", machine: run.verdict === "infra" }] : [],
    )
    .toSorted((a, b) => Date.parse(a.run.startedAt ?? "") - Date.parse(b.run.startedAt ?? ""))
    .slice(-SHOWN);
  const onBranch = bars.filter((bar) => bar.run.branch === known.branch);
  const lastPass = onBranch.findLastIndex((bar) => !bar.failed);
  const broke = lastPass >= 0 && onBranch.length - lastPass > 2 ? onBranch[lastPass + 1] : undefined;
  return { bars, brokeAt: broke ? bars.indexOf(broke) : null };
}
export type RunBar = NonNullable<ReturnType<typeof runHistory>>["bars"][number];
