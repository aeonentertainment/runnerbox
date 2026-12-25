import type { SinceDay, SinceFacts } from "@runnerbox/contracts";
import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";
import { jobTotals } from "../history/jobTotals.ts";
import { isFailure } from "./jobs.ts";
import type { InboxInput } from "./rules.ts";

// When a job counts for a morning: when it finished, or, still running, when it was queued.
const at = (job: JobRecord) => Date.parse(job.completedAt ?? job.createdAt);
// The daily totals' rule for a job that ran: it got a runner and wasn't skipped.
const counts = (job: JobRecord) => job.runner !== null && job.conclusion !== "skipped";

// What Home's line says about the time since each morning in `days` (newest first), repository by
// repository: how much ran and failed, counted as the daily totals count them, how much of that
// failed on the head of the signed-in user's own open pull requests, and whether the morning's day
// saw any job. "Yours" is unknown, not none, without the sign-in, the repository's pull requests,
// or the commit of every failure.
export function sinceFacts(input: Pick<InboxInput, "jobs" | "openPulls" | "login">, days: ReadonlyArray<SinceDay>): SinceFacts {
  const login = input.login?.toLowerCase();
  const byRepo = Map.groupBy(input.jobs, (job) => job.repo);
  const repos = [...byRepo.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([repo, jobs]) => {
      const pulls = login ? input.openPulls?.get(repo) : undefined;
      const own = pulls === undefined ? null : new Set(pulls.filter((pull) => pull.author.toLowerCase() === login).map((pull) => pull.headSha));
      const windows = days.map(({ from, to }) => {
        const start = Date.parse(from);
        const end = Date.parse(to);
        const since = jobTotals(jobs.filter((job) => at(job) >= start));
        const failedSince = jobs.filter((job) => at(job) >= start && job.runner !== null && isFailure(job));
        return {
          ran: since.jobs,
          passed: since.passed,
          failed: since.failed,
          yours: own === null || failedSince.some((job) => job.headSha === undefined) ? null : failedSince.filter((job) => job.headSha !== undefined && own.has(job.headSha)).length,
          active: jobs.some((job) => counts(job) && at(job) >= start && at(job) < end),
        };
      });
      return { repo, windows };
    });
  return { repos, signedIn: input.login ?? null };
}
