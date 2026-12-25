import { explainGitHubError } from "../github/explain-github-error.ts";
import { createGitHubClient, findToken } from "../github/github-client.ts";
import { RateLimitStop } from "../github/rate-limit-stop.ts";
import type { createJobLog } from "./job-log.ts";
import { clockTime, count, coverage, createProgressDisplay, plural } from "./sync-progress.ts";
import { type SyncProgress, syncJobs } from "./sync-jobs.ts";

type ReportSync = { repo: string; days: number; since: Date; until: Date; store: ReturnType<typeof createJobLog> };

const SIGN_IN = "run `gh auth login` or set GITHUB_TOKEN to a token that can read Actions";

// The sync `report` runs before it reports, with a progress line on stderr. Ctrl-C, or the rate
// limit, ends it early with a note on what the report covers. Throws a sentence for the user when
// GitHub can't give the history at all.
export async function syncForReport({ repo, days, since, until, store }: ReportSync) {
  const token = findToken();
  const window = `${plural(days, "day")} of ${repo}`;
  if (token === null) console.error(`No GitHub token, so reading ${repo} as a public repository, within GitHub's 60 requests an hour.`);

  // The first Ctrl-C stops reading and still reports. A second one quits.
  const controller = new AbortController();
  const interrupt = () => (controller.signal.aborted ? process.exit(130) : controller.abort());
  process.on("SIGINT", interrupt);

  const client = createGitHubClient(token, controller.signal);
  const display = createProgressDisplay(process.stderr, window);
  const started = Date.now();
  let progress: SyncProgress = { runs: 0, runsRead: 0, jobsRead: 0, added: 0, newestRead: 0, readSince: null };
  const interrupted = () => {
    process.exitCode = 130;
    return { complete: false, noWorkflows: false, note: `Stopped at Ctrl-C. ${coverage(progress)} Run it again to read the rest.` };
  };
  try {
    progress = await syncJobs({
      repo,
      since,
      until,
      source: client,
      store,
      onProgress: (latest) => {
        progress = latest;
        display.update(latest);
      },
    });
    display.clear();
    // Ctrl-C while the last runs were being stored lets the sync finish, but it was still asked to stop.
    if (controller.signal.aborted) return interrupted();
    const seconds = Math.round((Date.now() - started) / 1000);
    console.error(`Read ${window}: ${plural(progress.jobsRead, "job")}, ${count(progress.added)} new, in ${seconds}s.`);
    // Telling "no workflows" from "nothing ran lately" costs a request, so it's asked only when it matters.
    const noWorkflows = progress.runs === 0 && (await client.workflowCount(repo).catch(() => null)) === 0;
    if (controller.signal.aborted) return interrupted();
    return { complete: true, note: null, noWorkflows };
  } catch (error) {
    display.clear();
    if (controller.signal.aborted) return interrupted();
    if (!(error instanceof RateLimitStop)) throw new Error(explainGitHubError(error, repo, token !== null));
    const note =
      token === null
        ? `Without a token GitHub allows 60 requests an hour. ${coverage(progress)} To read the rest, ${SIGN_IN}.`
        : `${error.message} ${coverage(progress)} Run it again after ${clockTime(error.until)} to read the rest.`;
    return { complete: false, noWorkflows: false, note };
  } finally {
    process.off("SIGINT", interrupt);
  }
}
