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

// Each open pull request's checks. This machine's job history answers for the runs it holds whole,
// at no cost, and GitHub is asked for the rest through the sign-in, which the App lets read Actions.
// An answer that isn't whole never reads as finished: what was read shows, failures included, with
// a check still waiting for the rest, so a pull request is never called safe on half an answer.
//
// What bounds the calls to GitHub: only when a client asks for the reviews view, only for its open
// pull requests, which are on repositories with reviews on, and a commit at most once per look at
// those pull requests (at most every 20 seconds, Reviews.ts). One ask lists the commit's runs, then
// the jobs of each run's current attempt not already read whole after it ended, from history or an
// earlier ask, at most 5 pages of 100. An attempt that ended is read once: past those pages, the
// rest stay counted, not read. Every request repeats its last ETag, so an unchanged list is a 304,
// which GitHub doesn't count. A repository GitHub refuses or doesn't know is skipped for the rest
// of the look; any other reply that isn't an answer stops the asking until the next look, and a
// limit until the time GitHub gave.

type Commit = { readonly repo: string; readonly headSha: string };
// What GitHub last said about a commit: the jobs of each of its runs' current attempts, by
// `id:attempt`, and whether that is the attempt's last word: it had ended and was read to the end
// of the pages. `complete` is false when the look didn't get every attempt's answer.
type RunJobs = { readonly final: boolean; readonly jobs: ReadonlyArray<CommitJob> };
type Answer = { readonly lookedAt: number; readonly complete: boolean; readonly runs: ReadonlyMap<string, RunJobs> };

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 14;
// A commit with more runs than this shows the newest this many.
const RUNS_PER_COMMIT = 100;
const JOBS_PER_PAGE = 100;
const JOB_PAGES = 5;

// Why GitHub gave no answer: `repo` when it refused or doesn't know that one repository, so the
// others are still asked; `stop` when it asked to wait or failed, so this look asks nothing more,
// and nothing until `untilMs` when GitHub named a time.
type NoAnswer = { readonly kind: "repo" } | { readonly kind: "stop"; readonly untilMs: number | null };
const noAnswer = (reply: Reply): NoAnswer =>
  reply.kind === "forbidden" || reply.kind === "missing" ? { kind: "repo" } : { kind: "stop", untilMs: reply.kind === "limited" ? reply.untilMs : null };
const STOP: NoAnswer = { kind: "stop", untilMs: null };

// A check that stands for jobs not read, so the pull request stays waiting on them.
const unread = (runId: number, attempt: number, workflow: string | null, name: string): CommitJob => ({ runId, attempt, workflow, name, state: "waiting", startedAt: null, completedAt: null });
const NOT_READ = unread(0, 0, null, "Checks GitHub didn't give this time");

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
  // When GitHub said asking may start again.
  let waitUntil = 0;

  // The jobs history recorded on each of the commits, by commit, from runs it holds whole: as many
  // jobs as GitHub listed for the run when it was synced. A record from before that count was kept
  // proves nothing, so its run is left to GitHub. A log that can't be read leaves GitHub to answer.
  const history = Effect.fn("PullChecks.history")(function* (commits: ReadonlyArray<Commit>) {
    const since = (yield* Clock.currentTimeMillis) - HISTORY_DAYS * DAY_MS;
    const wanted = new Set(commits.map(keyOf));
    const held = new Map<string, CommitJob[]>();
    for (const repo of new Set(commits.map((commit) => commit.repo))) {
      const records = (yield* logs.jobs(repo, since).pipe(Effect.orElseSucceed(() => []))).filter((record) => wanted.has(keyOf({ repo, headSha: record.headSha ?? "" })));
      for (const run of Map.groupBy(records, (record) => record.runId).values()) {
        const listed = Math.max(0, ...run.map((record) => record.runJobs ?? 0));
        if (listed === 0 || new Set(run.map((record) => record.jobId)).size < listed) continue;
        for (const record of run) {
          const key = keyOf({ repo, headSha: record.headSha ?? "" });
          held.set(key, [...(held.get(key) ?? []), jobOfRecord(record)]);
        }
      }
    }
    return held;
  });

  // One attempt's jobs, page by page, and how many it has past the pages read, null when GitHub
  // doesn't say. `failed` when a page gave no answer, with the pages before it.
  const attemptJobs = Effect.fn("PullChecks.attemptJobs")(function* (repo: string, runId: number, attempt: number, token: string) {
    const jobs: CommitJob[] = [];
    for (let page = 1; ; page++) {
      const reply = yield* Effect.promise(() => reader.get(`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${JOBS_PER_PAGE}&page=${page}`, token));
      if (reply.kind !== "ok") return { jobs, failed: noAnswer(reply) };
      const listed = jobsOf(reply.body);
      if (listed === null) return { jobs, failed: STOP };
      jobs.push(...listed.jobs);
      if (listed.jobs.length < JOBS_PER_PAGE || (listed.total !== null && jobs.length >= listed.total)) return { jobs, unread: 0 };
      if (page === JOB_PAGES) return { jobs, unread: listed.total === null ? null : listed.total - jobs.length };
    }
  });

  // GitHub's answer for one commit, as much of it as it gave, and why it stopped short if it did.
  // Paths are built from a repository the App is installed on, a checked commit ID and run IDs and
  // attempts GitHub gave.
  const ask = Effect.fn("PullChecks.ask")(function* ({ repo, headSha }: Commit, held: ReadonlyArray<CommitJob>, known: Answer | undefined, token: string) {
    const listed = yield* Effect.promise(() => reader.get(`repos/${repo}/actions/runs?head_sha=${headSha}&per_page=${RUNS_PER_COMMIT}`, token));
    const runs = listed.kind === "ok" ? runsOf(listed.body) : null;
    if (runs === null) return { runs: known?.runs ?? new Map<string, RunJobs>(), failed: listed.kind === "ok" ? STOP : noAnswer(listed) };
    const answered = new Map<string, RunJobs>();
    let failed: NoAnswer | null = null;
    for (const run of runs) {
      const attempt = `${run.id}:${run.attempt}`;
      const recorded = held.filter((job) => job.runId === run.id && job.attempt === run.attempt);
      const before = known?.runs.get(attempt);
      if (recorded.length > 0) answered.set(attempt, { final: true, jobs: recorded });
      else if (before?.final) answered.set(attempt, before);
      else if (failed !== null) {
        if (before) answered.set(attempt, before);
      } else {
        const read = yield* attemptJobs(repo, run.id, run.attempt, token);
        // What was read before goes first, so a later read of the same job replaces it.
        if ("failed" in read) {
          failed = read.failed;
          answered.set(attempt, { final: false, jobs: [...(before?.jobs ?? []), ...read.jobs] });
          continue;
        }
        const rest = read.unread === 0 ? [] : [unread(run.id, run.attempt, read.jobs[0]?.workflow ?? null, read.unread === null ? "More jobs not read" : `${read.unread} more jobs not read`)];
        // Read after the list said the attempt ended, so these are its last.
        answered.set(attempt, { final: run.ended, jobs: [...read.jobs, ...rest] });
      }
    }
    return { runs: answered, failed };
  });

  const of = (commits: ReadonlyArray<Commit>, token: string, lookedAt: number) =>
    asking.withPermits(1)(
      Effect.gen(function* () {
        const open = commits.filter((commit) => commit.headSha !== "");
        const keys = new Set(open.map(keyOf));
        for (const key of answers.keys()) if (!keys.has(key)) answers.delete(key);
        const held = yield* history(open);
        let answering = (yield* Clock.currentTimeMillis) >= waitUntil;
        let asked = false;
        const refused = new Set<string>();
        for (const commit of open) {
          const key = keyOf(commit);
          const known = answers.get(key);
          if (known !== undefined && known.lookedAt >= lookedAt) continue;
          if (!answering || refused.has(commit.repo)) {
            answers.set(key, { lookedAt, complete: false, runs: known?.runs ?? new Map() });
            continue;
          }
          asked = true;
          const answer = yield* ask(commit, held.get(key) ?? [], known, token);
          if (answer.failed?.kind === "stop") {
            answering = false;
            if (answer.failed.untilMs !== null) waitUntil = Math.max(waitUntil, answer.failed.untilMs);
          }
          if (answer.failed?.kind === "repo") refused.add(commit.repo);
          answers.set(key, { lookedAt, complete: answer.failed === null, runs: answer.runs });
        }
        // Only after a look's asking, so each commit's list keeps its ETag until the next look.
        if (asked) reader.prune();
        return (commit: Commit) => {
          const key = keyOf(commit);
          const answer = answers.get(key);
          if (!keys.has(key) || answer === undefined) return [];
          const runs = [...answer.runs.values()].flatMap((run) => run.jobs);
          return checksOf([...(held.get(key) ?? []), ...runs, ...(answer.complete ? [] : [NOT_READ])]);
        };
      }),
    );

  return PullChecks.of({ of });
});

export const layer = Layer.effect(PullChecks, make);
