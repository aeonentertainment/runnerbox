import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { HistorySyncView, RepoSync } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { createGitHubClient, REPO_NAME } from "runnerbox/src/github/github-client.ts";
import { explainGitHubError } from "runnerbox/src/github/explain-github-error.ts";
import { GitHubResponseError } from "runnerbox/src/github/github-response-error.ts";
import { RateLimitStop } from "runnerbox/src/github/rate-limit-stop.ts";
import { createJobLog } from "runnerbox/src/tracking/job-log.ts";
import { DAY_MS, type SyncProgress, syncJobs } from "runnerbox/src/tracking/sync-jobs.ts";
import { type Covered, lockHolder, type ReadMark, readMark, tryAcquireSyncLock } from "runnerbox/src/tracking/sync-lock.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as GitHub from "../github/GitHub.ts";
import { GitHubSignIn } from "../github/GitHubSignIn.ts";
import { type ReadingToken, readingTokens } from "../github/readingToken.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { noteVisibility, withVisibility } from "./repoVisibility.ts";
import * as StateLogs from "./StateLogs.ts";

// Keeps job history current, as `report` and its hourly timer do, through the core's own sync,
// for the repositories the owner chose: the ones the server's GitHub App is installed on, and the
// ones a person read with `report` or `open`. Each is read again once what was read in full is an
// hour old (the core's read mark, sync-lock.ts), or at once while it doesn't reach back FIRST_DAYS.
// It reads with report.env's token or the App sign-in's, whichever GitHub lets read the repository
// (readingToken.ts), and stops where the core's client does, to
// leave the hourly limit to other tools, until that limit resets. One repository is read at a
// time, under the core's lock, so a `report` or timer reading the same log at once is never
// doubled: whichever comes second waits (`report`) or skips it until its next look (here).
export class HistorySync extends Context.Service<
  HistorySync,
  {
    // What the sync is doing, now and whenever that changes, looked at every few seconds.
    readonly changes: Stream.Stream<HistorySyncView>;
  }
>()("runnerbox/server/history/HistorySync") {}

// At most this many repositories are kept current, the App's first, so an App installed on every
// repository of a large account can't spend the hourly limit on all of them.
export const MAX_REPOS = 20;
// What's kept current reaches back this far, as `report` reads by default. Every read goes back as
// far, newest first, so a rerun of an older run is found; runs already stored cost a listing only.
const FIRST_DAYS = 7;
const VIEW_EVERY_MS = 3_000;
const EMPTY_AGAIN_MS = 5 * 60_000;

const logPath = (stateDir: string, repo: string) => join(stateDir, `${repo.replace("/", "__")}.ndjson`);
const LOCKED_LOG = /^(.+?)__(.+)\.ndjson\.lock$/;

// Whether a mark reaches back as far as is kept current, give or take the day a window starts on.
const reachesBack = (mark: ReadMark | null, now: number) => mark !== null && Date.parse(mark.since) <= now - (FIRST_DAYS - 1) * DAY_MS;
const throughOf = (mark: ReadMark | null) => (mark === null ? 0 : Date.parse(mark.through));
// GitHub refused this token for the repository, as for one only the App can see; another may read it.
const refusedFor = (cause: unknown) => cause instanceof GitHubResponseError && [401, 403, 404].includes(cause.status);

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerPaths.ServerPaths;
  const config = yield* QueueConfig;
  const signedIn = yield* GitHubSignIn;
  const github = yield* GitHub.GitHub;
  const logs = yield* StateLogs.StateLogs;
  const checkMs = config.timing.historyCheckMs ?? 60_000;
  const everyMs = config.timing.historyEveryMs ?? 3_600_000;

  // What only this server knows: its own read under way, why its last read of each stopped and when
  // it may try again, and when it may read at all after the hourly limit ran short.
  const reading = new Map<string, number>();
  const problems = new Map<string, { readonly problem: string; readonly at: number; readonly retryAt: number }>();
  // Which token last read each repository.
  const working = new Map<string, ReadingToken["from"]>();
  let pausedUntil: number | null = null;
  let canRead = false;
  // The chosen repositories as the last look found them, so showing them never asks GitHub.
  let repos: ReadonlyArray<string> = [];
  // When the sync last asked GitHub where the App is installed: on its first look, then hourly.
  let askedAt = Number.NEGATIVE_INFINITY;

  const markOf = (repo: string) => Effect.promise(() => readMark(logPath(stateDir, repo)));

  // The App's repositories, then those with a log a person chose, the most recently read first, up
  // to MAX_REPOS. A log the App's sync made goes once the App no longer reaches its repository.
  const chosen = (askGitHub: boolean) =>
    Effect.gen(function* () {
      const reach = askGitHub ? yield* github.reach.pipe(Effect.orElseSucceed(() => null)) : null;
      const installed = reach !== null ? reach.repos : yield* github.known;
      const fromLogs = yield* logs.repos.pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const marked = yield* Effect.forEach(fromLogs, (repo) => markOf(repo).pipe(Effect.map((mark) => ({ repo, mark }))));
      const byPerson = marked.filter(({ mark }) => mark?.by !== "app").toSorted((a, b) => throughOf(b.mark) - throughOf(a.mark));
      // Asked only once GitHub answered: until then, as when the sign-in isn't ready yet, the next look asks again.
      return { repos: [...new Set([...installed, ...byPerson.map(({ repo }) => repo)].filter((name) => REPO_NAME.test(name)))].slice(0, MAX_REPOS), asked: reach !== null && reach.problem === null, installed: installed.length };
    });

  // The tokens to try for a repository: the one that read it last, else the sign-in's where the App
  // is installed on it, else report.env's first.
  const ordered = (repo: string, tokens: ReadonlyArray<ReadingToken>, installed: ReadonlyArray<string>) => {
    const first = working.get(repo) ?? (installed.includes(repo) ? "sign-in" : "report.env");
    return tokens.toSorted((a, b) => Number(b.from === first) - Number(a.from === first));
  };

  // Reads one repository, if no other process is, and marks what it read in full as it lets go. A
  // token GitHub refuses for this repository hands over to the next. Being stopped, by the server
  // closing or the repository no longer being chosen, aborts its requests and waits for the sync to
  // settle before the lock goes. Returns false when the hourly limit ran short, which ends the look.
  const readOne = (repo: string, tokens: ReadonlyArray<ReadingToken>) =>
    Effect.gen(function* () {
      const path = logPath(stateDir, repo);
      const lock = yield* Effect.promise(() => tryAcquireSyncLock(path).catch(() => null));
      if (lock === null) return true;
      const now = yield* Clock.currentTimeMillis;
      const mark = yield* Effect.promise(() => readMark(path));
      const window = { since: new Date(now - FIRST_DAYS * DAY_MS), until: new Date(now) };
      const installed = yield* github.known;
      const by: ReadMark["by"] = mark?.by === "cli" || !installed.includes(repo) ? "cli" : "app";
      const controller = new AbortController();
      let latest: SyncProgress | null = null;
      // Whether the repository is private, once a listed run said.
      let visibility: boolean | undefined;
      // The runs from the newest that were all read, when a read stops early.
      const partly = (): Covered | null => {
        const progress: SyncProgress | null = latest;
        return progress !== null && progress.newestRead > 0 && progress.readSince !== null ? withVisibility({ since: progress.readSince, through: window.until.toISOString() }, visibility) : null;
      };
      const full = () => withVisibility({ since: window.since.toISOString(), through: window.until.toISOString() }, visibility);
      let running: Promise<{ readonly finished: boolean; readonly cause: unknown }> = Promise.resolve({ finished: false, cause: null });
      const release = (covered: Covered | null) => Effect.promise(() => lock.release(covered, by).catch(() => undefined));
      reading.set(repo, 0);
      // While it reads, a repository that stops being chosen, such as one the App was taken off, is let go.
      const watch = yield* Effect.forkChild(
        Effect.forever(
          Effect.gen(function* () {
            yield* Effect.sleep(checkMs);
            if (!(yield* chosen(false)).repos.includes(repo)) controller.abort();
          }),
        ),
      );
      const attempts = Effect.gen(function* () {
        let outcome: { readonly finished: boolean; readonly cause: unknown } = { finished: false, cause: new Error("No token to read it with.") };
        for (const candidate of ordered(repo, tokens, installed)) {
          const noted = noteVisibility(createGitHubClient(candidate.token, controller.signal, config.apiBase));
          running = syncJobs({
            repo,
            ...window,
            source: noted.source,
            store: lock.guard(createJobLog(path)),
            onProgress: (progress) => {
              latest = progress;
              visibility ??= noted.private();
              reading.set(repo, progress.added);
            },
          }).then(
            () => ({ finished: true, cause: null }),
            (cause: unknown) => ({ finished: false, cause }),
          );
          outcome = yield* Effect.promise(() => running);
          visibility ??= noted.private();
          if (outcome.finished) working.set(repo, candidate.from);
          if (outcome.finished || !refusedFor(outcome.cause)) break;
        }
        return outcome;
      });
      // Lets go only once the sync has settled, so no request or append comes after the lock goes.
      const outcome = yield* attempts.pipe(
        Effect.onInterrupt(() => Effect.sync(() => controller.abort()).pipe(Effect.andThen(Effect.promise(() => running)), Effect.andThen(Effect.suspend(() => release(partly()))))),
        Effect.ensuring(Fiber.interrupt(watch)),
        Effect.ensuring(Effect.sync(() => reading.delete(repo))),
      );
      yield* release(outcome.finished ? full() : partly());
      return yield* recordOutcome(repo, outcome, controller.signal.aborted, now);
    });

  const recordOutcome = (repo: string, outcome: { readonly finished: boolean; readonly cause: unknown }, aborted: boolean, startedAt: number) =>
    Effect.gen(function* () {
      if (outcome.finished) {
        problems.delete(repo);
        return true;
      }
      if (aborted) return true;
      if (outcome.cause instanceof RateLimitStop) {
        pausedUntil = outcome.cause.until.getTime();
        return false;
      }
      // The core's sentence for the person, as `report` says it, rather than GitHub's bare status.
      const problem = explainGitHubError(outcome.cause, repo, true);
      problems.set(repo, { problem, at: startedAt, retryAt: startedAt + everyMs });
      yield* Effect.logWarning(`history: reading ${repo} stopped: ${problem}`);
      return true;
    });

  // One look: every chosen repository whose read is an hour old or doesn't reach back far enough,
  // the longest unread first. A read another process finished since one of the server's failed
  // clears that failure.
  const look = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const { tokens } = yield* readingTokens(config.reportEnvPath, signedIn);
    canRead = tokens.length > 0;
    const found = yield* chosen(canRead && now - askedAt >= everyMs);
    // While GitHub lists no repository for the App, as just after it's installed, it's asked again soon.
    if (found.asked) askedAt = found.installed === 0 ? now - everyMs + EMPTY_AGAIN_MS : now;
    repos = found.repos;
    const marks = yield* Effect.forEach(repos, (repo) => markOf(repo).pipe(Effect.map((mark) => ({ repo, mark }))));
    for (const { repo, mark } of marks) if (throughOf(mark) > (problems.get(repo)?.at ?? Number.POSITIVE_INFINITY)) problems.delete(repo);
    if (!canRead || (pausedUntil !== null && now < pausedUntil)) return;
    pausedUntil = null;
    const due = marks
      .filter(({ repo, mark }) => (!reachesBack(mark, now) || now - throughOf(mark) >= everyMs) && (problems.get(repo)?.retryAt ?? 0) <= now)
      .toSorted((a, b) => throughOf(a.mark) - throughOf(b.mark));
    for (const { repo } of due) {
      if (!(yield* readOne(repo, tokens))) return;
    }
  });

  // The first look waits one `checkMs` after start, so a starting server asks GitHub nothing at once.
  yield* Effect.forkScoped(Effect.forever(Effect.sleep(checkMs).pipe(Effect.andThen(look), Effect.catchCause((cause) => Effect.logWarning("history: a look at GitHub failed", cause)))));

  // The chosen repositories and any another process is reading, each with its lock and read mark.
  const view = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const locked = yield* Effect.promise(() =>
      readdir(stateDir)
        .catch((): string[] => [])
        .then((names) =>
          names.flatMap((name) => {
            const match = LOCKED_LOG.exec(name);
            return match ? [`${match[1]}/${match[2]}`] : [];
          }),
        ),
    );
    // With every log on disk too, so a read another process made, or one this server hasn't looked
    // at yet, shows from its first job.
    const onDisk = (yield* chosen(false)).repos;
    const shown = [...new Set([...repos, ...onDisk, ...reading.keys(), ...locked])].toSorted();
    const each = yield* Effect.forEach(shown, (repo) =>
      Effect.promise(async (): Promise<RepoSync> => {
        const path = logPath(stateDir, repo);
        const [holder, mark, log] = await Promise.all([lockHolder(path, now), readMark(path), stat(path).catch(() => null)]);
        const added = reading.get(repo);
        return { repo, reading: added !== undefined || holder !== null, added: added ?? null, writtenAt: log === null ? null : log.mtime.toISOString(), readAt: mark?.through ?? null, readBackTo: mark?.since ?? null, complete: reachesBack(mark, now), problem: problems.get(repo)?.problem ?? null, isPrivate: mark?.private ?? null };
      }),
    );
    return { canRead, pausedUntil: pausedUntil !== null && now < pausedUntil ? new Date(pausedUntil).toISOString() : null, repos: each } satisfies HistorySyncView;
  });

  const changes = Stream.fromEffectSchedule(view, Schedule.spaced(VIEW_EVERY_MS)).pipe(Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)));

  return HistorySync.of({ changes });
});

export const layer = Layer.effect(HistorySync, make);
