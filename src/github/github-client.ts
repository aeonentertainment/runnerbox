import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { type } from "arktype";
import { GitHubResponseError } from "./github-response-error.ts";
import { RateLimitStop } from "./rate-limit-stop.ts";

export const GITHUB_API = "https://api.github.com";
// owner/name. Dots are allowed in names like .github, but not `..`, which would change the API path.
export const REPO_NAME = /^[\w-]+\/(?!\.\.?$)[\w.-]+$/;
const PAGE_SIZE = 100;
// GitHub stops returning results past this many when a run list is filtered.
const FILTERED_RESULT_CAP = 1000;
// The rate limit belongs to the user, not to this tool, and that user's other tools may mint
// runners. Stopping early means a large sync can't leave them unable to start jobs.
const REQUESTS_TO_LEAVE = 1000;
// Actions tokens, and requests without a token, have a much smaller hourly limit, where a fixed
// floor would stop every sync.
const SHARE_TO_LEAVE = 0.2;
// Requests start at least this far apart, so a few at once stay well under GitHub's secondary
// limit of 900 a minute, which the same account's other tools share.
const REQUEST_GAP_MS = 125;
// How long GitHub asks a client to wait after a secondary limit that names no time.
const SECONDARY_WAIT_MS = 60_000;

const WorkflowRun = type({ id: "number", run_attempt: "number", created_at: "string", conclusion: "string | null" });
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
export function createGitHubClient(token: string | null, signal = new AbortController().signal) {
  const headers = token === null ? API_HEADERS : githubHeaders(token);
  // What the latest response said is left of the hour, and the requests sent since.
  let budget: Budget | null = null;
  let pending = 0;
  let nextStart = 0;

  async function get(path: string, params: Record<string, string | number>): Promise<unknown> {
    const delay = nextStart - Date.now();
    nextStart = Math.max(Date.now(), nextStart) + REQUEST_GAP_MS;
    if (delay > 0) await wait(delay, undefined, { signal });
    // Counting requests still out keeps a few at once from all passing the floor together.
    if (budget && budget.remaining - pending < Math.min(REQUESTS_TO_LEAVE, budget.limit * SHARE_TO_LEAVE)) {
      throw new RateLimitStop(`Stopped with ${budget.remaining} GitHub requests left this hour, to keep some for other tools.`, budget.reset);
    }

    const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
    pending++;
    try {
      const response = await fetch(`${GITHUB_API}/${path}?${query}`, { headers, signal });
      budget = laterBudget(budget, budgetOf(response));
      if (response.ok) return await response.json();
      throw await refusal(response, path);
    } finally {
      pending--;
    }
  }

  return {
    // Yields the completed runs created between `since` and `until`, newest first, a page at a time,
    // each with an estimate of how many the window holds. A filtered list stops at 1,000 results,
    // so past that it asks again for the runs older than the oldest it has.
    async *runs(repo: string, since: Date, until: Date) {
      const seen = new Set<number>();
      const span = Math.max(1, until.getTime() - since.getTime());
      let before = until;
      for (;;) {
        const seenBefore = seen.size;
        let oldest = before;
        for (let page = 1; ; page++) {
          const body = parse(
            RunPage,
            await get(`repos/${repo}/actions/runs`, {
              created: `${searchTime(since)}..${searchTime(before)}`,
              status: "completed",
              exclude_pull_requests: "true",
              per_page: PAGE_SIZE,
              page,
            }),
          );
          const fresh = body.workflow_runs.filter((run) => !seen.has(run.id));
          for (const run of fresh) seen.add(run.id);
          const last = body.workflow_runs.at(-1);
          if (last) oldest = new Date(last.created_at);
          // The count is exact below the cap. Past it, where GitHub's count also stops at 2,500, the
          // pace of the runs listed so far says more.
          const paced = body.total_count < FILTERED_RESULT_CAP ? 0 : (seen.size * span) / Math.max(1, until.getTime() - oldest.getTime());
          const done = body.workflow_runs.length < PAGE_SIZE;
          yield { runs: fresh, total: done ? seen.size : Math.round(Math.max(seenBefore + body.total_count, paced, seen.size)) };
          if (done) return;
          if (page * PAGE_SIZE >= FILTERED_RESULT_CAP) break;
        }
        // The next list ends on the oldest run's second, repeating it, so no run of that second is missed.
        before = oldest.getTime() < before.getTime() ? oldest : new Date(before.getTime() - 1000);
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

async function refusal(response: Response, path: string) {
  const body = ErrorBody(await response.json().catch(() => null));
  const detail = body instanceof type.errors ? "" : body.message;
  if (response.status === 403 || response.status === 429) {
    if (response.headers.get("x-ratelimit-remaining") === "0") {
      return new RateLimitStop("GitHub's hourly limit for these requests is used up.", resetOf(response));
    }
    const retryAfter = Number(response.headers.get("retry-after"));
    if (retryAfter > 0 || /secondary rate limit/i.test(detail)) {
      return new RateLimitStop("GitHub asked for fewer requests at once.", new Date(Date.now() + (retryAfter > 0 ? retryAfter * 1000 : SECONDARY_WAIT_MS)));
    }
  }
  return new GitHubResponseError(response.status, path, detail);
}

function parse<T>(schema: (data: unknown) => T | type.errors, data: unknown): T {
  const parsed = schema(data);
  if (parsed instanceof type.errors) throw new Error(`Unexpected GitHub response: ${parsed.summary}`);
  return parsed;
}
