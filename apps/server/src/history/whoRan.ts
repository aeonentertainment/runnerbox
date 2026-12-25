import type { JobRecord } from "runnerbox/src/tracking/job-record.ts";

// Who ran a job, by the runner's name, never the labels it asked for: a job asking for a label of
// its own, such as `linux-box` or an ARC scale set's name, isn't GitHub's for lacking
// `self-hosted`. GitHub names its runners "GitHub Actions <n>", and runnerbox names its own
// `<install>-<kind>-<slot>-<epoch seconds>` (report.ts's runnerGroup); any other is someone else's.
export const ranOnGitHub = (job: Pick<JobRecord, "runner">) => job.runner !== null && /^GitHub Actions( \d+)?$/.test(job.runner);
export const ranOnRunnerbox = (job: Pick<JobRecord, "runner">) => job.runner !== null && /^.+-\d+-\d{10}$/.test(job.runner);
