import type { Check } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { createGitHubReader, type Reply } from "../github/githubReader.ts";
import * as StateLogs from "../history/StateLogs.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { checksOf, type CommitJob, jobOfRecord, jobsOf, runsOf } from "./commitChecks.ts";

// Each open pull request's checks. This machine's job history answers for the runs it holds, at no
// cost, and GitHub is asked for the rest through the sign-in, which the App lets read Actions.
//
// What bounds the calls to GitHub: only when a client asks for the reviews view, only for its open
// pull requests, which are on repositories with reviews on, and a commit at most once per look at
// those pull requests (at most every 20 seconds, Reviews.ts). One ask lists the commit's runs, then
// the jobs of each run attempt not already known to have ended, from history or an earlier ask, at
// most 5 pages of 100. A re-run is a new attempt, so it's fetched. Every request repeats its last
// ETag, so an unchanged list is a 304, which GitHub doesn't count. A repository GitHub refuses or
// doesn't know is skipped for the rest of the look; any other reply that isn't an answer, a limit
// above all, stops the asking until the next look.

type Commit = { readonly repo: string; readonly headSha: string };
// What GitHub last said about a commit: the jobs of each of its runs' current attempts, by
// `id:attempt`, and whether that attempt had ended. It keeps the jobs history held then, so a commit
// that ages out of the history read below keeps them.
type RunJobs = { readonly ended: boolean; readonly jobs: ReadonlyArray<CommitJob> };
type Answer = { readonly lookedAt: number; readonly runs: ReadonlyMap<string, RunJobs> };

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 14;
// A commit with more runs than this shows the newest this many.
const RUNS_PER_COMMIT = 100;
// GitHub lists a run's jobs 100 to a page. A run with more than this many pages has the rest
// counted, not read, and shows them as one check still waiting.
const JOBS_PER_PAGE = 100;
const JOB_PAGES = 5;

// Why GitHub gave no answer: `repo` when it refused or doesn't know that one repository, so the
// others are still asked; `stop` when it asked to wait or failed, so this look asks nothing more.
type NoAnswer = { readonly kind: "repo" } | { readonly kind: "stop" };
const noAnswer = (reply: Reply): NoAnswer => ({ kind: reply.kind === "forbidden" || reply.kind === "missing" ? "repo" : "stop" });

export class PullChecks extends Context.Service<
  PullChecks,
  {
    // The checks of each commit given, by a lookup that's empty for one not given. `lookedAt` is when
    // the pull requests were last listed, which paces the asking.
    readonly of: (commits: ReadonlyArray<Commit>, token: string, lookedAt: number) => Effect.Effect<(commit: Commit) => ReadonlyArray<Check>>;
  }
>()("runnerbox/server/reviews/PullChecks") {}

const keyOf = ({ repo, headSha }: Commit) => `${repo}@${headSha}`;

const make = Effect.gen(function* () {
  const { apiBase } = yield* QueueConfig;
  const logs = yield* StateLogs.StateLogs;
  const reader = createGitHubReader(apiBase);
  const asking = yield* Semaphore.make(1);
  const answers = new Map<string, Answer>();

  // The jobs history recorded on each of the commits, by commit. A log that can't be read leaves GitHub to answer.
  const history = Effect.fn("PullChecks.history")(function* (commits: ReadonlyArray<Commit>) {
    const since = (yield* Clock.currentTimeMillis) - HISTORY_DAYS * DAY_MS;
    const wanted = new Set(commits.map(keyOf));
    const held = new Map<string, CommitJob[]>();
    for (const repo of new Set(commits.map((commit) => commit.repo))) {
      for (const record of yield* logs.jobs(repo, since).pipe(Effect.orElseSucceed(() => []))) {
        const key = keyOf({ repo, headSha: record.headSha ?? "" });
        if (wanted.has(key)) held.set(key, [...(held.get(key) ?? []), jobOfRecord(record)]);
      }
    }
    return held;
  });

  // An attempt's jobs, page by page, and how many it has past the pages read.
  const runJobs = Effect.fn("PullChecks.runJobs")(function* (repo: string, runId: number, token: string) {
    const jobs: CommitJob[] = [];
    for (let page = 1; ; page++) {
      const reply = yield* Effect.promise(() => reader.get(`repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=${JOBS_PER_PAGE}&page=${page}`, token));
      if (reply.kind !== "ok") return noAnswer(reply);
      const listed = jobsOf(reply.body);
      if (listed === null) return { kind: "stop" } as const;
      jobs.push(...listed.jobs);
      if (listed.jobs.length < JOBS_PER_PAGE || jobs.length >= listed.total || page === JOB_PAGES) return { kind: "jobs", jobs, unread: Math.max(0, listed.total - jobs.length) } as const;
    }
  });

  // GitHub's answer for one commit, or why it gave none. Paths are built from a repository the App
  // is installed on, a checked commit ID and run IDs GitHub gave.
  const ask = Effect.fn("PullChecks.ask")(function* ({ repo, headSha }: Commit, held: ReadonlyArray<CommitJob>, known: Answer | undefined, token: string) {
    const listed = yield* Effect.promise(() => reader.get(`repos/${repo}/actions/runs?head_sha=${headSha}&per_page=${RUNS_PER_COMMIT}`, token));
    if (listed.kind !== "ok") return noAnswer(listed);
    const runs = runsOf(listed.body);
    if (runs === null) return { kind: "stop" } as const;
    const answered = new Map<string, RunJobs>();
    for (const run of runs) {
      const attempt = `${run.id}:${run.attempt}`;
      // History records a run's jobs only once every one has ended.
      const recorded = held.filter((job) => job.runId === run.id && job.attempt === run.attempt);
      const before = known?.runs.get(attempt);
      if (recorded.length > 0) answered.set(attempt, { ended: true, jobs: recorded });
      else if (before?.ended) answered.set(attempt, before);
      else {
        const read = yield* runJobs(repo, run.id, token);
        if (read.kind !== "jobs") return read;
        const workflow = read.jobs[0]?.workflow ?? null;
        const rest: CommitJob[] = read.unread > 0 ? [{ runId: run.id, attempt: run.attempt, workflow, name: `${read.unread} more jobs not read`, state: "waiting", startedAt: null, completedAt: null }] : [];
        // Read after the list said the attempt ended, so these are its last, unless some went unread.
        answered.set(attempt, { ended: run.ended && read.unread === 0, jobs: [...read.jobs, ...rest] });
      }
    }
    return { kind: "runs", runs: answered } as const;
  });

  const of = (commits: ReadonlyArray<Commit>, token: string, lookedAt: number) =>
    asking.withPermits(1)(
      Effect.gen(function* () {
        const open = commits.filter((commit) => commit.headSha !== "");
        const keys = new Set(open.map(keyOf));
        for (const key of answers.keys()) if (!keys.has(key)) answers.delete(key);
        const held = yield* history(open);
        let answering = true;
        let asked = false;
        const refused = new Set<string>();
        for (const commit of open) {
          const key = keyOf(commit);
          const known = answers.get(key);
          if (known !== undefined && known.lookedAt >= lookedAt) continue;
          const asking = answering && !refused.has(commit.repo);
          asked ||= asking;
          const answer = asking ? yield* ask(commit, held.get(key) ?? [], known, token) : null;
          if (answer?.kind === "stop") answering = false;
          if (answer?.kind === "repo") refused.add(commit.repo);
          answers.set(key, { lookedAt, runs: answer?.kind === "runs" ? answer.runs : (known?.runs ?? new Map()) });
        }
        // Only after a look's asking, so each commit's list keeps its ETag until the next look.
        if (asked) reader.prune();
        return (commit: Commit) => {
          const key = keyOf(commit);
          const runs = [...(answers.get(key)?.runs.values() ?? [])];
          return keys.has(key) ? checksOf([...(held.get(key) ?? []), ...runs.flatMap((run) => run.jobs)]) : [];
        };
      }),
    );

  return PullChecks.of({ of });
});

export const layer = Layer.effect(PullChecks, make);
