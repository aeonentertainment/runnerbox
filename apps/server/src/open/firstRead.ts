import { join } from "node:path";
import { explainGitHubError } from "runnerbox/src/github/explain-github-error.ts";
import { createGitHubClient, findToken } from "runnerbox/src/github/github-client.ts";
import { RateLimitStop } from "runnerbox/src/github/rate-limit-stop.ts";
import { createJobLog } from "runnerbox/src/tracking/job-log.ts";
import { clockTime, count, coverage, createProgressDisplay, plural } from "runnerbox/src/tracking/sync-progress.ts";
import { DAY_MS, type SyncProgress, syncJobs } from "runnerbox/src/tracking/sync-jobs.ts";
import { whileSyncLocked } from "runnerbox/src/tracking/sync-lock.ts";
import { noteVisibility, withVisibility } from "../history/repoVisibility.ts";

const DAYS = 7;

// `open`'s first read of a repository's history, as `report` reads it: the last 7 days, newest
// first, with this machine's `gh` login or GITHUB_TOKEN, under the log's lock, a progress line on
// stderr, and a read mark for what it read in full. Aborting `signal` stops it. Resolves to the
// line to print after it; throws a sentence for the user when GitHub can't give the history.
export async function firstRead(repo: string, stateDir: string, signal: AbortSignal) {
  const token = findToken();
  const until = new Date();
  const since = new Date(until.getTime() - DAYS * DAY_MS);
  const path = join(stateDir, `${repo.replace("/", "__")}.ndjson`);
  const window = `${plural(DAYS, "day")} of ${repo}`;
  const started = Date.now();
  const onWait = ({ pid }: { pid: number }) => console.error(`Waiting for another sync of ${repo} to finish (pid ${pid})...`);
  const read = await whileSyncLocked(path, onWait, async (guard) => {
    const display = createProgressDisplay(process.stderr, window);
    let progress: SyncProgress | null = null;
    const noted = noteVisibility(createGitHubClient(token, signal));
    const partly = () => (progress !== null && progress.newestRead > 0 && progress.readSince !== null ? withVisibility({ since: progress.readSince, through: until.toISOString() }, noted.private()) : null);
    try {
      const done = await syncJobs({
        repo,
        since,
        until,
        source: noted.source,
        store: guard(createJobLog(path)),
        onProgress: (latest) => {
          progress = latest;
          display.update(latest);
        },
      });
      display.clear();
      const seconds = Math.round((Date.now() - started) / 1000);
      return { result: `Read ${window}: ${plural(done.jobsRead, "job")}, ${count(done.added)} new, in ${seconds}s.`, covered: withVisibility({ since: since.toISOString(), through: until.toISOString() }, noted.private()) };
    } catch (error) {
      display.clear();
      const sofar = progress ?? { runs: 0, runsRead: 0, jobsRead: 0, added: 0, newestRead: 0, readSince: null };
      if (signal.aborted) return { result: `Stopped. ${coverage(sofar)}`, covered: partly() };
      if (error instanceof RateLimitStop) return { result: `${error.message} ${coverage(sofar)} Run it again after ${clockTime(error.until)} to read the rest.`, covered: partly() };
      throw new Error(explainGitHubError(error, repo, token !== null));
    }
  }, { signal });
  return read === null ? "Stopped while another process was reading it." : read.result;
}
