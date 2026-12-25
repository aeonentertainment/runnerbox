import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { type } from "arktype";
import { GitHubResponseError } from "./github-response-error.ts";
import { RateLimitStop } from "./rate-limit-stop.ts";

export const GITHUB_API = "https://api.github.com";
// owner/name. Dots are allowed in names like .github, but not `..`, which would change the API path.
export const REPO_NAME = /^[\w-]+\/(?!\.\.?$)[\w.-]+$/;
const PAGE_SIZE = 100;
// GitHub returns at most this many results for a filtered run list, and counts exactly below it.
const FILTERED_RESULT_CAP = 1000;
// The rate limit belongs to the user, not to this tool, and that user's other tools may mint
// runners. Stopping early means a large sync can't leave them unable to start jobs.
const REQUESTS_TO_LEAVE = 1000;
// Actions tokens, and requests without a token, have a much smaller hourly limit, where a fixed
// floor would stop every sync.
const SHARE_TO_LEAVE = 0.2;
const DAY_MS = 86_400_000;
// Requests start at least this far apart, so a few at once stay well under GitHub's secondary
// limit of 900 a minute, which the same account's other tools share.
const REQUEST_GAP_MS = 125;
// How long GitHub asks a client to wait after a secondary limit that names no time.
const SECONDARY_WAIT_MS = 60_000;

// `repository.private` says whether the repository is private, which every listed run carries.
const WorkflowRun = type({ id: "number", run_attempt: "number", "run_number?": "number", created_at: "string", updated_at: "string", conclusion: "string | null", "repository?": { private: "boolean" } });
const RunPage = type({ total_count: "number", workflow_runs: WorkflowRun.array() });
const WorkflowList = type({ total_count: "number" });
const ErrorBody = type({ message: "string" });

const Step = type({
  name: "string",
  conclusion: "string | null",
  "started_at?": "string | null",
  "completed_at?": "string | null",
});

const Job = type({
  id: "number",
  run_id: "number",
  run_attempt: "number",
  name: "string",
  conclusion: "string | null",
  created_at: "string",
  started_at: "string | null",
  completed_at: "string | null",
  runner_name: "string | null",
  labels: "string[]",
  head_branch: "string | null",
  "head_sha?": "string",
  workflow_name: "string | null",
  "steps?": Step.array(),
});
const JobPage = type({ jobs: Job.array() });

export type WorkflowRun = typeof WorkflowRun.infer;
export type GitHubJob = typeof Job.infer;

const API_HEADERS = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };

export function githubHeaders(token: string) {
  return { ...API_HEADERS, Authorization: `Bearer ${token}` };
}

// Prefers GITHUB_TOKEN, then the local gh login, or null when there's neither. The token only needs
// read access to Actions.
export function findToken() {
  const fromEnv = process.env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;

  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

// Reads a repository's Actions history. Without a token it can read only public repositories,
// within GitHub's 60 requests an hour. Aborting `signal` stops every request, in flight or not.
// `apiBase` is GitHub's API host but in tests.
export function createGitHubClient(token: string | null, signal = new AbortController().signal, apiBase = GITHUB_API) {
  const headers = token === null ? API_HEADERS : githubHeaders(token);
  // What the latest response said is left of the hour, and the requests sent since.
  let budget: Budget | null = null;
  let pending = 0;
  let nextStart = 0;

  // Once GitHub says to wait, or the floor is reached, every request after refuses the same way.
  let stopped: RateLimitStop | null = null;
  // While a 403's body is read to tell a secondary limit from a permission, other requests wait,
  // each for every such body still being read.
  const deciding = new Set<Promise<unknown>>();

  async function get(path: string, params: Record<string, string | number>): Promise<unknown> {
    const delay = nextStart - Date.now();
    nextStart = Math.max(Date.now(), nextStart) + REQUEST_GAP_MS;
    if (delay > 0) await wait(delay, undefined, { signal });
    while (deciding.size > 0) await Promise.allSettled(deciding);
    if (stopped) throw stopped;
    // Counting requests still out keeps a few at once from all passing the floor together.
    if (budget && budget.remaining - pending <= Math.min(REQUESTS_TO_LEAVE, budget.limit * SHARE_TO_LEAVE)) {
      stopped = new RateLimitStop(`Stopped with ${budget.remaining} GitHub requests left this hour, to keep some for other tools.`, budget.reset);
      throw stopped;
    }

    const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
    pending++;
    try {
      const response = await fetch(`${apiBase}/${path}?${query}`, { headers, signal });
      budget = laterBudget(budget, budgetOf(response));
      if (response.ok) return await response.json();
      // Headers that already say it's a limit stop everything at once, before any body is read.
      const limit = limitOf(response);
      if (limit) {
        stopped ??= limit;
        throw limit;
      }
      if (response.status !== 403) throw await refusal(response, path);
      // A secondary limit may name itself only in the body, so nothing else starts until it's read.
      const decided = refusal(response, path).then((refused) => {
        if (refused instanceof RateLimitStop) stopped ??= refused;
        return refused;
      });
      deciding.add(decided);
      throw await decided.finally(() => deciding.delete(decided));
    } finally {
      pending--;
    }
  }

  // Lists the completed runs created between `from` and `to`, newest first. Each page asks for the
  // runs created at or before the oldest one seen, never by offset, so a run that reopens between
  // pages can't push another past a page, and GitHub's cap of 1,000 results for a filtered list
  // never applies. Only within one second, when a page holds nothing new, does it page by offset.
  async function* listRuns(repo: string, from: Date, to: Date, seen: Set<number>) {
    const list = async (range: string, page: number) =>
      parse(RunPage, await get(`repos/${repo}/actions/runs`, { created: range, status: "completed", exclude_pull_requests: "true", per_page: PAGE_SIZE, page }));
    let before = to;
    for (;;) {
      const body = await list(`${searchTime(from)}..${searchTime(before)}`, 1);
      const fresh = body.workflow_runs.filter((run) => !seen.has(run.id));
      // Runs listed again, from the second the last page ended on, are in this page's count too.
      const newer = seen.size - (body.workflow_runs.length - fresh.length);
      for (const run of fresh) seen.add(run.id);
      const last = body.workflow_runs.at(-1);
      const oldest = last ? Date.parse(last.created_at) : before.getTime();
      const done = body.workflow_runs.length < PAGE_SIZE;
      yield { fresh, newer, counted: body.total_count, oldest, done };
      if (done) return;
      if (fresh.length > 0) {
        // The next page ends on the oldest run's second, repeating it, so none of that second is missed.
        before = new Date(oldest);
        continue;
      }
      // A full page from one second, all seen: the rest of that second by offset, then past it.
      const second = searchTime(before);
      for (let page = 2; ; page++) {
        const within = await list(`${second}..${second}`, page);
        const more = within.workflow_runs.filter((run) => !seen.has(run.id));
        for (const run of more) seen.add(run.id);
        yield { fresh: more, newer: seen.size, counted: 0, oldest, done: false };
        if (within.workflow_runs.length < PAGE_SIZE) break;
      }
      before = new Date(before.getTime() - 1000);
    }
  }

  return {
    // Yields the completed runs created between `since` and `until`, newest first, a page at a time,
    // each with an estimate of how many the window holds. Then, from the day before `since`, the
    // runs updated since it, such as a rerun of one created just before the window: a sync run
    // again later still reads those, without fetching the day's other runs' jobs.
    async *runs(repo: string, since: Date, until: Date) {
      const seen = new Set<number>();
      const span = Math.max(1, until.getTime() - since.getTime());
      for await (const page of listRuns(repo, since, until, seen)) {
        const paced = page.counted < FILTERED_RESULT_CAP ? 0 : (seen.size * span) / Math.max(1, until.getTime() - page.oldest);
        yield { runs: page.fresh, total: page.done ? seen.size : Math.round(Math.max(page.newer + page.counted, paced, seen.size)) };
      }
      let total = seen.size;
      for await (const page of listRuns(repo, new Date(since.getTime() - DAY_MS), new Date(since.getTime() - 1000), seen)) {
        const updated = page.fresh.filter((run) => Date.parse(run.updated_at) >= since.getTime());
        total += updated.length;
        yield { runs: updated, total };
      }
    },

    // Returns the jobs from every attempt of a run, so reruns stay visible.
    async jobs(repo: string, runId: number) {
      const jobs: GitHubJob[] = [];
      for (let page = 1; ; page++) {
        const body = parse(
          JobPage,
          await get(`repos/${repo}/actions/runs/${runId}/jobs`, {
            filter: "all",
            per_page: PAGE_SIZE,
            page,
          }),
        );
        jobs.push(...body.jobs);
        if (body.jobs.length < PAGE_SIZE) return jobs;
      }
    },

    async workflowCount(repo: string) {
      return parse(WorkflowList, await get(`repos/${repo}/actions/workflows`, { per_page: 1 })).total_count;
    },
  };
}

type Budget = { remaining: number; limit: number; reset: Date };

function budgetOf(response: Response): Budget | null {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const limit = response.headers.get("x-ratelimit-limit");
  if (remaining === null || limit === null) return null;
  return { remaining: Number(remaining), limit: Number(limit), reset: resetOf(response) };
}

// Answers can arrive out of order, so the lower count of the same hour wins, and a new hour wins.
function laterBudget(known: Budget | null, next: Budget | null) {
  if (!known || !next) return next ?? known;
  if (next.reset.getTime() !== known.reset.getTime()) return next.reset > known.reset ? next : known;
  return next.remaining < known.remaining ? next : known;
}

const resetOf = (response: Response) => new Date(Number(response.headers.get("x-ratelimit-reset")) * 1000);

// GitHub's search syntax takes whole seconds.
const searchTime = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

// A limit the status and headers alone show: a 429, an hour used up, or a Retry-After.
function limitOf(response: Response) {
  if (response.status !== 403 && response.status !== 429) return null;
  if (response.headers.get("x-ratelimit-remaining") === "0") {
    return new RateLimitStop("GitHub's hourly limit for these requests is used up.", resetOf(response));
  }
  const retryAfter = Number(response.headers.get("retry-after"));
  if (response.status === 429 || retryAfter > 0) {
    return new RateLimitStop("GitHub asked for fewer requests at once.", new Date(Date.now() + (retryAfter > 0 ? retryAfter * 1000 : SECONDARY_WAIT_MS)));
  }
  return null;
}

// Any other refusal, from its body: a 403 that names a secondary limit, or a permission or other error.
async function refusal(response: Response, path: string) {
  const body = ErrorBody(await response.json().catch(() => null));
  const detail = body instanceof type.errors ? "" : body.message;
  if (response.status === 403 && /secondary rate limit/i.test(detail)) {
    return new RateLimitStop("GitHub asked for fewer requests at once.", new Date(Date.now() + SECONDARY_WAIT_MS));
  }
  return new GitHubResponseError(response.status, path, detail);
}

function parse<T>(schema: (data: unknown) => T | type.errors, data: unknown): T {
  const parsed = schema(data);
  if (parsed instanceof type.errors) throw new Error(`Unexpected GitHub response: ${parsed.summary}`);
  return parsed;
}
