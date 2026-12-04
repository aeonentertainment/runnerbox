import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { type CommitStatus, TURNED_OFF, worse } from "./pullStatus.ts";

// The `RunnerBox review` status on pull request heads, which a branch rule can require. A review
// and the once-a-minute pass both say here what each pull request's head should show, and GitHub
// is asked only when what a commit should show differs from what it was last really given. Two pull
// requests on one commit give it the worse of their two words.

export const STATUS_CONTEXT = "RunnerBox review";
// Commits whose last status is remembered. Past this the oldest are forgotten, which costs at most a repeat.
const REMEMBERED = 5000;
// GitHub is asked for at most this many statuses a pass, so a first pass over many open pull
// requests, or one after a restart, spreads over the next passes.
const POSTS_PER_PASS = 30;
// A status GitHub didn't take waits 1, 2, 4, then at most 16 passes before it's asked again.
const MOST_PASSES_WAITED = 16;
// GitHub answers 403 to an App without Commit statuses: Read and write. A repository where every
// head the pass has a word on was refused that way this many times in a row isn't asked again
// until the server restarts, its sign-in changes, or which repositories have the status on changes.
const FORBIDDEN_TIMES = 2;

export type Head = { readonly repo: string; readonly number: number; readonly sha: string };

export class ReviewStatus extends Context.Service<
  ReviewStatus,
  {
    // A review's word on its own head, set now. Says whether GitHub has what the commit should show.
    readonly set: (head: Head, token: string, status: CommitStatus) => Effect.Effect<boolean>;
    // The pass's word on a head, sent at the pass's end.
    readonly claim: (head: Head, status: CommitStatus) => Effect.Effect<void>;
    // Ends a pass. `open` is every head it saw on a repository with reviews on; a word on any other
    // is dropped. Each commit whose word changed is set once, and a pending status this server set
    // on a repository where `on` is now false is settled as turned off.
    readonly settle: (token: string, open: ReadonlyArray<Head>, on: (repo: string) => boolean) => Effect.Effect<void>;
    // The repositories where GitHub refuses every status, which aren't asked any more.
    readonly forbidden: Effect.Effect<ReadonlyArray<string>>;
  }
>()("runnerbox/server/reviews/ReviewStatus") {}

const commitOf = (head: { readonly repo: string; readonly sha: string }) => `${head.repo}@${head.sha}`;
const wordOf = (head: Head) => `${head.repo}#${head.number}@${head.sha}`;

const make = Effect.gen(function* () {
  const { apiBase } = yield* QueueConfig;
  // Each pull request's word on each head, by `wordOf`.
  const words = new Map<string, { readonly head: Head; readonly status: CommitStatus }>();
  // What GitHub took last for each commit, by `commitOf`; only what it really took.
  const given = new Map<string, { readonly said: string; readonly state: CommitStatus["state"] }>();
  // Commits GitHub refused or didn't answer for: how often in a row, and the last pass that waits.
  const waiting = new Map<string, { readonly failures: number; readonly until: number }>();
  // Commits GitHub answered 403 for, and how often in a row.
  const refusals = new Map<string, number>();
  const stopped = new Set<string>();
  // The sign-in and the repositories with the status on, as of the last pass.
  let asked = "";
  let passes = 0;

  // The worse of every pull request's word on the commit.
  const wanted = (repo: string, sha: string) => {
    let status: CommitStatus | null = null;
    for (const word of words.values()) if (word.head.repo === repo && word.head.sha === sha) status = status === null ? word.status : worse(status, word.status);
    return status;
  };

  const post = (repo: string, sha: string, token: string, status: CommitStatus) =>
    Effect.gen(function* () {
      const key = commitOf({ repo, sha });
      const reply = yield* Effect.promise(() =>
        githubRequest(apiBase, "POST", `repos/${repo}/statuses/${sha}`, token, { state: status.state, context: STATUS_CONTEXT, description: status.description.slice(0, 140), ...(status.url === undefined ? {} : { target_url: status.url }) }),
      );
      if (reply.kind === "error" && reply.status === 403) refusals.set(key, (refusals.get(key) ?? 0) + 1);
      else refusals.delete(key);
      if (reply.kind !== "ok") {
        const failures = (waiting.get(key)?.failures ?? 0) + 1;
        waiting.set(key, { failures, until: passes + Math.min(2 ** (failures - 1), MOST_PASSES_WAITED) });
        return false;
      }
      waiting.delete(key);
      given.delete(key);
      given.set(key, { said: JSON.stringify(status), state: status.state });
      if (given.size > REMEMBERED) given.delete(given.keys().next().value ?? key);
      return true;
    });

  // A review's own word goes out at once, waiting or not: there are at most three a review.
  const set = (head: Head, token: string, status: CommitStatus) =>
    Effect.suspend(() => {
      words.set(wordOf(head), { head, status });
      if (stopped.has(head.repo)) return Effect.succeed(false);
      const now = wanted(head.repo, head.sha) ?? status;
      return given.get(commitOf(head))?.said === JSON.stringify(now) ? Effect.succeed(true) : post(head.repo, head.sha, token, now);
    });

  const claim = (head: Head, status: CommitStatus) => Effect.sync(() => void words.set(wordOf(head), { head, status }));

  const settle = (token: string, open: ReadonlyArray<Head>, on: (repo: string) => boolean) =>
    Effect.gen(function* () {
      passes += 1;
      const now = [token, ...new Set(open.map((head) => head.repo).filter(on))].join("\n");
      if (now !== asked) stopped.clear();
      asked = now;
      const seen = new Set(open.map(wordOf));
      for (const [key, word] of words) if (!seen.has(key) || !on(word.head.repo)) words.delete(key);
      const due = new Map<string, { readonly repo: string; readonly sha: string; readonly status: CommitStatus }>();
      for (const { head } of words.values()) {
        const status = wanted(head.repo, head.sha);
        if (status !== null) due.set(commitOf(head), { repo: head.repo, sha: head.sha, status });
      }
      for (const [key, last] of given) {
        const [repo = "", sha = ""] = key.split("@");
        if (last.state === "pending" && !on(repo)) due.set(key, { repo, sha, status: TURNED_OFF });
      }
      for (const key of waiting.keys()) if (!due.has(key)) waiting.delete(key);
      for (const key of refusals.keys()) if (!due.has(key)) refusals.delete(key);
      const sends = [...due].filter(([key, { repo, status }]) => !stopped.has(repo) && given.get(key)?.said !== JSON.stringify(status) && (waiting.get(key)?.until ?? 0) < passes);
      yield* Effect.forEach(sends.slice(0, POSTS_PER_PASS), ([, { repo, sha, status }]) => post(repo, sha, token, status), { discard: true });
      const byRepo = Map.groupBy(due.keys(), (key) => key.split("@")[0] ?? "");
      for (const [repo, keys] of byRepo) if (keys.every((key) => (refusals.get(key) ?? 0) >= FORBIDDEN_TIMES)) stopped.add(repo);
    });

  return ReviewStatus.of({ set, claim, settle, forbidden: Effect.sync(() => [...stopped]) });
});

export const layer = Layer.effect(ReviewStatus, make);
