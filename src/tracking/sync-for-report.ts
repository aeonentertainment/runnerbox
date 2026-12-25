import { explainGitHubError } from "../github/explain-github-error.ts";
import { createGitHubClient, findToken } from "../github/github-client.ts";
import { RateLimitStop } from "../github/rate-limit-stop.ts";
import type { createJobLog } from "./job-log.ts";
import { clockTime, count, coverage, createProgressDisplay, plural } from "./sync-progress.ts";
import { type SyncProgress, syncJobs } from "./sync-jobs.ts";

// `budgetMs` stops reading after that long and reports from the newest jobs, as on a terminal,
// where a first answer matters more than all of it. Null reads everything.
// `label` names the repository in what's printed, hashed under --redact.
type ReportSync = { repo: string; label: string; days: number; since: Date; until: Date; store: ReturnType<typeof createJobLog>; budgetMs: number | null };

const SIGN_IN = "run `gh auth login` or set GITHUB_TOKEN to a token that can read Actions";

// The sync `report` runs before it reports, with a progress line on stderr. Ctrl-C, the budget or
// the rate limit ends it early with a note on what the report covers, and `readSince` says how far
// back from the newest it read without a gap. Throws a sentence for the user when GitHub can't give
// the history at all.
export async function syncForReport({ repo, label, days, since, until, store, budgetMs }: ReportSync) {
  const token = findToken();
  const window = `${plural(days, "day")} of ${label}`;
  if (token === null) console.error(`No GitHub token, so reading ${label} as a public repository, within GitHub's 60 requests an hour.`);

  // The first Ctrl-C stops reading and still reports. A second one quits.
  const controller = new AbortController();
  const interrupt = () => (controller.signal.aborted ? process.exit(130) : controller.abort());
  process.on("SIGINT", interrupt);
  let outOfTime = false;
  const budget =
    budgetMs === null
      ? undefined
      : setTimeout(() => {
          outOfTime = true;
          controller.abort();
        }, budgetMs);

  const client = createGitHubClient(token, controller.signal);
  const display = createProgressDisplay(process.stderr, window);
  const started = Date.now();
  let progress: SyncProgress = { runs: 0, runsRead: 0, jobsRead: 0, added: 0, newestRead: 0, readSince: null };
  const partial = (note: string) => ({ complete: false, noWorkflows: false, note, readSince: progress.readSince });
  const interrupted = () => {
    if (outOfTime) {
      return partial(`That's the first ${plural(Math.round((budgetMs ?? 0) / 1000), "second")} of reading, from the newest jobs. ${coverage(progress)} Run it again to read on from there, or add --full to wait for all of it.`);
    }
    process.exitCode = 130;
    return partial(`Stopped at Ctrl-C. ${coverage(progress)} Run it again to read the rest.`);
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
    // Ctrl-C while the last runs were being stored lets the sync finish, but it was still asked to
    // stop. The budget running out once everything was read changes nothing.
    if (controller.signal.aborted && !outOfTime) return interrupted();
    const seconds = Math.round((Date.now() - started) / 1000);
    console.error(`Read ${window}: ${plural(progress.jobsRead, "job")}, ${count(progress.added)} new, in ${seconds}s.`);
    // Telling "no workflows" from "nothing ran lately" costs a request, so it's asked only when it matters.
    const noWorkflows = progress.runs === 0 && (await client.workflowCount(repo).catch(() => null)) === 0;
    if (controller.signal.aborted && !outOfTime) return interrupted();
    return { complete: true, note: null, noWorkflows, readSince: progress.readSince };
  } catch (error) {
    display.clear();
    if (controller.signal.aborted) return interrupted();
    if (!(error instanceof RateLimitStop)) throw new Error(explainGitHubError(error, label, token !== null));
    const note =
      token === null
        ? `Without a token GitHub allows 60 requests an hour. ${coverage(progress)} To read the rest, ${SIGN_IN}.`
        : `${error.message} ${coverage(progress)} Run it again after ${clockTime(error.until)} to read the rest.`;
    return partial(note);
  } finally {
    clearTimeout(budget);
    process.off("SIGINT", interrupt);
  }
}
