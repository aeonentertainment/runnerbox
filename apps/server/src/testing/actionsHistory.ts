import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";

// GitHub's Actions history as the core's sync reads it, made from job records: the finished runs
// created in a window, newest first, and each run's jobs from every attempt. Answers null for any
// other path.
export function actionsHistory(records: ReadonlyArray<JobRecord>) {
  const runs = Map.groupBy(records, (record) => `${record.repo}\0${record.runId}`);
  return (path: string) => {
    const url = new URL(path, "http://x");
    const listed = /^\/repos\/([^/]+\/[^/]+)\/actions\/runs$/.exec(url.pathname);
    const [from = "", to = ""] = (url.searchParams.get("created") ?? "").split("..");
    if (listed && from !== "" && to !== "" && url.searchParams.get("status") === "completed") {
      // Newest first, as GitHub lists them, within the window the sync asks for.
      const found = [...runs.values()]
        .filter((jobs) => jobs[0]?.repo === listed[1] && Date.parse(jobs[0]?.createdAt ?? "") >= Date.parse(from) && Date.parse(jobs[0]?.createdAt ?? "") <= Date.parse(to))
        .toSorted((a, b) => (b[0]?.createdAt ?? "").localeCompare(a[0]?.createdAt ?? ""));
      const workflowRuns = found.slice(0, 100).map((jobs) => ({
        id: jobs[0]?.runId ?? 0,
        run_attempt: Math.max(...jobs.map(({ attempt }) => attempt)),
        created_at: jobs[0]?.createdAt ?? "",
        updated_at: jobs.map((job) => job.completedAt ?? job.createdAt).toSorted().at(-1) ?? "",
        conclusion: jobs.at(-1)?.conclusion ?? null,
        ...(jobs[0]?.runNumber === undefined ? {} : { run_number: jobs[0].runNumber }),
      }));
      return { total_count: found.length, workflow_runs: workflowRuns };
    }
    const jobsOf = /^\/repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/jobs$/.exec(url.pathname);
    if (jobsOf && url.searchParams.get("filter") === "all") {
      const jobs = Number(url.searchParams.get("page") ?? 1) > 1 ? [] : (runs.get(`${jobsOf[1]}\0${jobsOf[2]}`) ?? []);
      return {
        jobs: jobs.map((job) => ({
          id: job.jobId,
          run_id: job.runId,
          run_attempt: job.attempt,
          name: job.job,
          conclusion: job.conclusion,
          created_at: job.createdAt,
          started_at: job.startedAt,
          completed_at: job.completedAt,
          runner_name: job.runner ?? "",
          labels: job.labels,
          head_branch: job.branch,
          ...(job.headSha ? { head_sha: job.headSha } : {}),
          workflow_name: job.workflow,
          steps: job.steps.map((step) => ({ name: step.name, conclusion: step.conclusion, started_at: step.startedAt ?? null, completed_at: step.startedAt && step.ms !== null ? new Date(Date.parse(step.startedAt) + step.ms).toISOString() : null })),
        })),
      };
    }
    return null;
  };
}
