import type { Check } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { createGitHubReader, type Reply } from "../github/githubReader.ts";
import * as StateLogs from "../history/StateLogs.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { checksOf, type CommitJob, type CommitRun, jobOfRecord, jobsOf, runEnded, runsOf } from "./commitChecks.ts";

// Each open pull request's checks. Where a pull request stands comes from its head's workflow runs,
// by their own status and conclusion: it's safe only when GitHub listed every run on the head and
// each one passed or was skipped. Anything short of that leaves a check failed or waiting. Jobs
// only name what passed and failed: when they're missing or partial the list says so, and where the
// pull request stands doesn't change. The App reads Actions and not Checks, so checks from other
// apps aren't seen; GitHub's statusCheckRollup would need Checks.
//
// What bounds the calls to GitHub: only when a client asks for the reviews view, only for its open
// pull requests, which are on repositories with reviews on, and a commit at most once per look at
// those pull requests (at most every 20 seconds, Reviews.ts). One ask lists the commit's runs, at
// most 5 pages of 100, then each run attempt's jobs, at most 5 pages of 100: an attempt that ended
// is read once and kept, from this machine's job history when it holds the whole run, and one still
// going is read again each look. Every request repeats its last ETag, so an unchanged list is a
// 304, which GitHub doesn't count. A repository GitHub refuses or doesn't know is skipped for the
// rest of the look; any other reply that isn't an answer stops the asking until the next look, and
// a limit until the time GitHub gave.

type Commit = { readonly repo: string; readonly headSha: string };
// One run as the last look saw it, with its current attempt's jobs as far as they were read, and
// how many more it has: 0, a count, or null when GitHub didn't say.
type RunView = { readonly run: CommitRun; readonly jobs: ReadonlyArray<CommitJob>; readonly unlisted: number | null };
// `complete` is false when GitHub didn't list every run on the head this look; `runs` is then the
// last list it gave, and the commit stays waiting.
type Answer = { readonly lookedAt: number; readonly complete: boolean; readonly runs: ReadonlyArray<RunView> };
type AttemptJobs = { readonly jobs: ReadonlyArray<CommitJob>; readonly unlisted: number | null };

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 14;
const PER_PAGE = 100;
const PAGES = 5;

// Why GitHub gave no answer: `repo` when it refused or doesn't know that one repository, so the
// others are still asked; `stop` when it asked to wait or failed, so this look asks nothing more,
// and nothing until `untilMs` when GitHub named a time.
type NoAnswer = { readonly kind: "repo" } | { readonly kind: "stop"; readonly untilMs: number | null };
const noAnswer = (reply: Reply): NoAnswer =>
  reply.kind === "forbidden" || reply.kind === "missing" ? { kind: "repo" } : { kind: "stop", untilMs: reply.kind === "limited" ? reply.untilMs : null };
const STOP: NoAnswer = { kind: "stop", untilMs: null };

const note = (run: CommitRun, name: string, state: CommitJob["state"]): CommitJob => ({ runId: run.id, attempt: run.attempt, workflow: run.workflow, name, state, startedAt: null, completedAt: null });
const NOT_LISTED: CommitJob = { runId: 0, attempt: 0, workflow: null, name: "Runs GitHub didn't list this time", state: "waiting", startedAt: null, completedAt: null };

// A run's checks: its jobs, a line for jobs not listed, and the run itself whenever its jobs don't
// already show what it says, as a run that failed with no failed job listed, or one still queued
// with no jobs yet.
function runChecks({ run, jobs, unlisted }: RunView): CommitJob[] {
  const shown = jobs.some((job) => (run.state === "running" || run.state === "waiting" ? job.state === "running" || job.state === "waiting" : job.state === run.state));
  const rest = unlisted === 0 ? [] : [note(run, unlisted === null ? "Jobs GitHub didn't list" : `${unlisted} more jobs GitHub didn't list`, run.state === "failed" ? "skipped" : run.state)];
  return [...jobs, ...rest, ...(shown ? [] : [note(run, "Workflow run", run.state)])];
}

export class PullChecks extends Context.Service<
  PullChecks,
  {
    // The checks of each commit given, by a lookup that's empty for one not given. `lookedAt` is when
    // the pull requests were last listed, which paces the asking.
    readonly of: (commits: ReadonlyArray<Commit>, token: string, lookedAt: number) => Effect.Effect<(commit: Commit) => ReadonlyArray<Check>>;
  }
>()("runnerbox/server/reviews/PullChecks") {}

const keyOf = ({ repo, headSha }: Commit) => `${repo}@${headSha}`;
const attemptKey = (repo: string, runId: number, attempt: number) => `${repo}#${runId}:${attempt}`;

const make = Effect.gen(function* () {
  const { apiBase } = yield* QueueConfig;
  const logs = yield* StateLogs.StateLogs;
  const reader = createGitHubReader(apiBase);
  const asking = yield* Semaphore.make(1);
  const answers = new Map<string, Answer>();
  // The jobs of attempts that had ended when they were read, which never change.
  const ended = new Map<string, AttemptJobs>();
  // When GitHub said asking may start again.
  let waitUntil = 0;

  // The jobs history recorded for the commits' run attempts, from runs it holds whole: as many jobs
  // as GitHub listed for the run when it was synced. A record from before that count was kept
  // doesn't say, so its run is read from GitHub. A log that can't be read leaves GitHub to answer.
  const history = Effect.fn("PullChecks.history")(function* (commits: ReadonlyArray<Commit>) {
    const since = (yield* Clock.currentTimeMillis) - HISTORY_DAYS * DAY_MS;
    const held = new Map<string, CommitJob[]>();
    for (const repo of new Set(commits.map((commit) => commit.repo))) {
      const heads = new Set(commits.filter((commit) => commit.repo === repo).map((commit) => commit.headSha));
      const records = (yield* logs.jobs(repo, since).pipe(Effect.orElseSucceed(() => []))).filter((record) => heads.has(record.headSha ?? ""));
      for (const run of Map.groupBy(records, (record) => record.runId).values()) {
        const listed = Math.max(0, ...run.map((record) => record.runJobs ?? 0));
        if (listed === 0 || new Set(run.map((record) => record.jobId)).size < listed) continue;
        for (const record of run) {
          const key = attemptKey(repo, record.runId, record.attempt);
          held.set(key, [...(held.get(key) ?? []), jobOfRecord(record)]);
        }
      }
    }
    return held;
  });

  // Up to `PAGES` pages of a list, and how many it has past them: 0, a count, or null when GitHub
  // didn't say. `failed` when a page gave no answer, with the pages before it.
  const pages = <A>(path: string, token: string, decode: (body: unknown) => { readonly total: number | null; readonly items: ReadonlyArray<A> } | null) =>
    Effect.gen(function* () {
      const items: A[] = [];
      for (let page = 1; ; page++) {
        const reply = yield* Effect.promise(() => reader.get(`${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}&page=${page}`, token));
        if (reply.kind !== "ok") return { items, failed: noAnswer(reply) } as const;
        const listed = decode(reply.body);
        if (listed === null) return { items, failed: STOP } as const;
        items.push(...listed.items);
        const short = listed.items.length < PER_PAGE;
        if (short || (listed.total !== null && items.length >= listed.total) || page === PAGES) {
          const more = listed.total === null ? (short ? 0 : null) : Math.max(0, listed.total - items.length);
          return { items, more, failed: null } as const;
        }
      }
    });

  // GitHub's answer for one commit, and why it fell short if it did. Paths are built from a
  // repository the App is installed on, a checked commit ID and run IDs and attempts GitHub gave.
  const ask = Effect.fn("PullChecks.ask")(function* ({ repo, headSha }: Commit, held: ReadonlyMap<string, ReadonlyArray<CommitJob>>, known: Answer | undefined, token: string) {
    const listed = yield* pages(`repos/${repo}/actions/runs?head_sha=${headSha}`, token, (body) => {
      const runs = runsOf(body);
      return runs === null ? null : { total: runs.total, items: runs.runs };
    });
    if (listed.failed !== null) return { complete: false, runs: known?.runs ?? [], failed: listed.failed };
    // Every run listed must be this head's, and every run on it listed.
    const complete = listed.more === 0 && listed.items.every((run) => run.headSha === headSha);
    const before = new Map((known?.runs ?? []).map((view) => [attemptKey(repo, view.run.id, view.run.attempt), view]));
    const views: RunView[] = [];
    let failed: NoAnswer | null = null;
    for (const run of listed.items.filter((each) => each.headSha === headSha)) {
      const key = attemptKey(repo, run.id, run.attempt);
      const kept = ended.get(key) ?? (held.has(key) && runEnded(run) ? { jobs: held.get(key)!, unlisted: 0 } : undefined);
      if (kept !== undefined || failed !== null) {
        const jobs = kept ?? before.get(key) ?? { jobs: [], unlisted: null };
        views.push({ run, jobs: jobs.jobs, unlisted: jobs.unlisted });
        continue;
      }
      const read = yield* pages(`repos/${repo}/actions/runs/${run.id}/attempts/${run.attempt}/jobs`, token, (body) => {
        const jobs = jobsOf(body);
        return jobs === null ? null : { total: jobs.total, items: jobs.jobs };
      });
      if (read.failed !== null) {
        // Jobs only name what happened, so the run still stands as GitHub listed it.
        failed = read.failed;
        views.push({ run, jobs: read.items, unlisted: null });
        continue;
      }
      // Read after the list said the attempt ended, so these are its last.
      if (runEnded(run)) ended.set(key, { jobs: read.items, unlisted: read.more });
      views.push({ run, jobs: read.items, unlisted: read.more });
    }
    return { complete, runs: views, failed };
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
            answers.set(key, { lookedAt, complete: false, runs: known?.runs ?? [] });
            continue;
          }
          asked = true;
          const answer = yield* ask(commit, held, known, token);
          if (answer.failed?.kind === "stop") {
            answering = false;
            if (answer.failed.untilMs !== null) waitUntil = Math.max(waitUntil, answer.failed.untilMs);
          }
          if (answer.failed?.kind === "repo") refused.add(commit.repo);
          answers.set(key, { lookedAt, complete: answer.complete, runs: answer.runs });
        }
        // Ended attempts are kept only while an open pull request's head has them.
        const shown = new Set([...answers].flatMap(([key, answer]) => answer.runs.map((view) => attemptKey(key.slice(0, key.lastIndexOf("@")), view.run.id, view.run.attempt))));
        for (const key of ended.keys()) if (!shown.has(key)) ended.delete(key);
        // Only after a look's asking, so each commit's list keeps its ETag until the next look.
        if (asked) reader.prune();
        return (commit: Commit) => {
          const answer = answers.get(keyOf(commit));
          if (!keys.has(keyOf(commit)) || answer === undefined) return [];
          return checksOf([...answer.runs.flatMap(runChecks), ...(answer.complete ? [] : [NOT_LISTED])]);
        };
      }),
    );

  return PullChecks.of({ of });
});

export const layer = Layer.effect(PullChecks, make);
