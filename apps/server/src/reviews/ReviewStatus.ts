import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { PostingCredential } from "./PostingCredential.ts";
import { better, type CommitStatus, GONE_WHILE_PENDING, NO_PULL_REQUEST, TURNED_OFF, worse } from "./pullStatus.ts";
import { statusContext } from "./statusContext.ts";

// The `RunnerBox review / <base>` statuses on pull request heads, one context per base branch, which
// a branch rule can require. A review and the once-a-minute pass both say here what each pull
// request's head should show in its base's context, and GitHub is asked only when what a context
// should show differs from what it was last really given. A context has one post in flight at most:
// a review's waits for it and then sends what the context should show by then, and a pass leaves
// that context to its next pass, which sees what GitHub took.
//
// Pull requests that share a context share a head and a base, so they merge the same code into the
// same branch. A review of that head into that base speaks for all of them: the context shows the
// reviews' word, the worse of two. Without one, it shows the most favourable reason it wasn't
// reviewed, since each says only who opened the pull request, never what the code does. Merged
// words, a merged pull request's from the pass or a review after merging's own, count only where no
// other word does, so once a pass has given an open pull request its word, it never reads as merged
// and no merged word hides its failure or error.
//
// Each status goes out with the credential PostingCredential.ts picks, which never waits on the
// relay: the App's pass when one is in hand, else the owner's sign-in at once, and the owner's again
// whenever GitHub refuses the pass. A status isn't set again only because the credential changed,
// so one the owner set before a pass came isn't set twice. What GitHub answers a pass never counts
// toward a repository refusing every status, nor drops a status as one GitHub won't take: only its
// answers to the owner's own token do.

// Commits whose last status is remembered. Past this the oldest are forgotten, which costs at most a repeat.
const REMEMBERED = 5000;
// Passes ask GitHub for at most this many statuses a minute, so a first pass over many open pull
// requests or a week of merged ones, or one after a restart, spreads over the next minutes. Counted
// by time, not by pass, since pull request events run passes as often as every few seconds.
const POSTS_PER_MINUTE = 30;
// Of those, merged pull requests' heads get at most this many, leaving open ones at least 10 a minute.
const MERGED_PER_MINUTE = 20;
const MINUTE_MS = 60_000;
// A status GitHub didn't take waits 1, 2, 4, then at most 16 minutes before a pass asks again.
const LONGEST_WAIT_MS = 16 * MINUTE_MS;
// GitHub answers 403 to an App without Commit statuses: Read and write. A repository where every
// head the pass has a word on was refused that way this many times in a row isn't asked again
// until the server restarts, its sign-in changes, or which repositories have the status on changes.
const FORBIDDEN_TIMES = 2;
// A pending status a pass set is settled as without a pull request only once fully read lists of
// open pull requests have missed it this far apart, a poll's interval, so a pull request that moved
// between two pages of one listing, or two passes events ran seconds apart, doesn't settle it.
export const MISSING_FOR_MS = MINUTE_MS;

// A pull request's head, and the base it's into. `merged` on a merged pull request's word from the
// pass, or the word of a review that ran after merging.
export type Head = { readonly repo: string; readonly number: number; readonly sha: string; readonly base: string; readonly merged?: boolean };
type Target = { readonly repo: string; readonly sha: string; readonly base: string };
// `reviewed` is a review's word: one running, or what one that ended says.
type Word = { readonly head: Head; readonly status: CommitStatus; readonly reviewed: boolean };
type Given = { readonly target: Target; readonly said: string; readonly state: CommitStatus["state"]; readonly byReview: boolean };
// What a pass would send to a context. `over` on a settled word: the pending status it settles.
type Due = { readonly target: Target; readonly status: CommitStatus; readonly reviewed: boolean; readonly over?: Given };

export class ReviewStatus extends Context.Service<
  ReviewStatus,
  {
    // A review's word on its own head, set now. Says whether GitHub has what the context should show.
    readonly set: (head: Head, token: string, status: CommitStatus) => Effect.Effect<boolean>;
    // The pass's word on a head, sent at the pass's end. `reviewed` when it's what a review said.
    readonly claim: (head: Head, status: CommitStatus, reviewed: boolean) => Effect.Effect<void>;
    // Ends a pass. `open` and `merged` are every head of an open or merged pull request it saw on a
    // repository with reviews on; a word on any other is dropped. Each context whose word changed is
    // set once. A pending status this server set since it started is settled as turned off on a
    // repository where `on` is now false. One a pass set is settled as without a pull request once no
    // open pull request has had that head and base in two passes MISSING_FOR_MS apart, each on a
    // repository in `whole`, whose open pull requests were all read: as not reviewed, unless a review
    // had a word on it. A review settles its own as it ends.
    readonly settle: (token: string, open: ReadonlyArray<Head>, merged: ReadonlyArray<Head>, on: (repo: string) => boolean, whole: ReadonlyArray<string>) => Effect.Effect<void>;
    // The repositories where GitHub refuses every status, which aren't asked any more.
    readonly forbidden: Effect.Effect<ReadonlyArray<string>>;
  }
>()("runnerbox/server/reviews/ReviewStatus") {}

// Keys from JSON, so no repository, commit or base name can run into the next.
const targetOf = ({ repo, sha, base }: Target) => JSON.stringify([repo, sha, base]);
const wordOf = (head: Head) => JSON.stringify([head.repo, head.number, head.sha, head.base]);

const make = Effect.gen(function* () {
  const { apiBase } = yield* QueueConfig;
  const credential = yield* PostingCredential;
  // Each pull request's word on each head, by `wordOf`.
  const words = new Map<string, Word>();
  // What GitHub took last for each context on a commit, by `targetOf`; only what it really took.
  // `byReview` when it's a review's word, whoever sent it: the review settles its own pending status however it ends.
  const given = new Map<string, Given>();
  // Contexts GitHub refused or didn't answer for: how often in a row, and until when they wait.
  const waiting = new Map<string, { readonly failures: number; readonly until: number }>();
  // Pending contexts a pass set, by `targetOf`, and when a fully read list first missed them.
  const missing = new Map<string, number>();
  // Contexts a review had a word on, by `targetOf`, though GitHub may not have taken it: one a
  // pass set pending isn't settled as not reviewed, since the review may have read it.
  const withReviewWord = new Set<string>();
  // Contexts GitHub answered 404 or 422 for, with the status it didn't take: a commit it doesn't
  // have, or a status it won't ever take. Asked again only for another status.
  const dropped = new Map<string, string>();
  // When passes last asked GitHub for a status, within the last minute.
  let sent: ReadonlyArray<number> = [];
  let sentMerged: ReadonlyArray<number> = [];
  // Contexts GitHub answered 403 for, and how often in a row.
  const refusals = new Map<string, number>();
  const stopped = new Set<string>();
  // The sign-in and the repositories with the status on, as of the last pass.
  let asked = "";
  // One lock a context, by `targetOf`, kept while a post holds or waits for it. A post ends within
  // GitHub's request timeout, and an interrupted one lets go, so no context is held for good.
  const turns = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();
  const inTurn = <A>(key: string, use: (lock: Semaphore.Semaphore) => Effect.Effect<A>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const turn = turns.get(key) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
        turn.users += 1;
        turns.set(key, turn);
        return turn;
      }),
      (turn) => use(turn.lock),
      (turn) =>
        Effect.sync(() => {
          turn.users -= 1;
          if (turn.users === 0) turns.delete(key);
        }),
    );

  // What a context should show, and whether that's a review's word.
  const wanted = (target: Target): { readonly status: CommitStatus; readonly reviewed: boolean } | null => {
    const key = targetOf(target);
    const all = [...words.values()].filter((word) => targetOf(word.head) === key);
    const open = all.filter((word) => word.head.merged !== true);
    let reviewed: CommitStatus | null = null;
    let unreviewed: CommitStatus | null = null;
    for (const word of open.length > 0 ? open : all) {
      if (word.reviewed) reviewed = reviewed === null ? word.status : worse(reviewed, word.status);
      else unreviewed = unreviewed === null ? word.status : better(unreviewed, word.status);
    }
    if (reviewed !== null) return { status: reviewed, reviewed: true };
    return unreviewed === null ? null : { status: unreviewed, reviewed: false };
  };

  const post = (target: Target, token: string, status: CommitStatus, byReview: boolean) =>
    Effect.gen(function* () {
      const key = targetOf(target);
      const { repo, sha, base } = target;
      const { reply, poster } = yield* credential.write(repo, token, (as) =>
        githubRequest(apiBase, "POST", `repos/${repo}/statuses/${sha}`, as, { state: status.state, context: statusContext(base), description: status.description.slice(0, 140), ...(status.url === undefined ? {} : { target_url: status.url }) }),
      );
      if (reply.kind === "error" && reply.status === 403) refusals.set(key, (refusals.get(key) ?? 0) + 1);
      else refusals.delete(key);
      if (poster.by === "owner" && ((reply.kind === "refused" && reply.status === 404) || (reply.kind === "error" && reply.status === 422))) {
        waiting.delete(key);
        dropped.set(key, JSON.stringify(status));
        return false;
      }
      if (reply.kind !== "ok") {
        const failures = (waiting.get(key)?.failures ?? 0) + 1;
        waiting.set(key, { failures, until: (yield* Clock.currentTimeMillis) + Math.min(2 ** (failures - 1) * MINUTE_MS, LONGEST_WAIT_MS) });
        return false;
      }
      waiting.delete(key);
      given.delete(key);
      given.set(key, { target, said: JSON.stringify(status), state: status.state, byReview });
      if (given.size > REMEMBERED) given.delete(given.keys().next().value ?? key);
      return true;
    });

  // A review's own word goes out at once, waiting or not: there are at most three a review. Only a
  // post already in flight on its context goes first.
  const set = (head: Head, token: string, status: CommitStatus) =>
    Effect.suspend(() => {
      const key = targetOf(head);
      words.set(wordOf(head), { head, status, reviewed: true });
      withReviewWord.add(key);
      if (stopped.has(head.repo)) return Effect.succeed(false);
      return inTurn(key, (lock) =>
        lock.withPermits(1)(
          Effect.suspend(() => {
            const now = wanted(head) ?? { status, reviewed: true };
            return given.get(key)?.said === JSON.stringify(now.status) ? Effect.succeed(true) : post(head, token, now.status, now.reviewed);
          }),
        ),
      );
    });

  const claim = (head: Head, status: CommitStatus, reviewed: boolean) =>
    Effect.sync(() => {
      words.set(wordOf(head), { head, status, reviewed });
      if (reviewed) withReviewWord.add(targetOf(head));
    });

  const settle = (token: string, opened: ReadonlyArray<Head>, merged: ReadonlyArray<Head>, on: (repo: string) => boolean, whole: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      const open = [...opened, ...merged];
      const now = [token, ...new Set(open.map((head) => head.repo).filter(on))].join("\n");
      if (now !== asked) stopped.clear();
      asked = now;
      const seen = new Set(open.map(wordOf));
      for (const [key, word] of words) if (!seen.has(key) || !on(word.head.repo)) words.delete(key);
      const due = new Map<string, Due>();
      for (const { head } of words.values()) {
        const now = wanted(head);
        if (now !== null) due.set(targetOf(head), { target: head, ...now });
      }
      const targeted = new Set(open.map(targetOf));
      for (const [key, last] of given) {
        if (last.state !== "pending") continue;
        if (!on(last.target.repo)) due.set(key, { target: last.target, status: TURNED_OFF, reviewed: false, over: last });
        else if (!last.byReview && !targeted.has(key) && whole.includes(last.target.repo)) {
          const since = missing.get(key);
          if (since === undefined) missing.set(key, at);
          else if (at - since >= MISSING_FOR_MS) due.set(key, { target: last.target, status: withReviewWord.has(key) ? GONE_WHILE_PENDING : NO_PULL_REQUEST, reviewed: false, over: last });
        }
      }
      for (const key of missing.keys()) if (targeted.has(key) || given.get(key)?.state !== "pending") missing.delete(key);
      const worded = new Set([...words.values()].map(({ head }) => targetOf(head)));
      for (const key of withReviewWord) if (!given.has(key) && !worded.has(key)) withReviewWord.delete(key);
      for (const key of dropped.keys()) if (!due.has(key)) dropped.delete(key);
      for (const key of waiting.keys()) if (!due.has(key)) waiting.delete(key);
      for (const key of refusals.keys()) if (!due.has(key)) refusals.delete(key);
      // Merged pull requests' heads go last, and only up to their share of the minute.
      const openTargets = new Set(opened.map(targetOf));
      const later = new Set(merged.map(targetOf).filter((key) => !openTargets.has(key)));
      sent = sent.filter((time) => at - time < MINUTE_MS);
      sentMerged = sentMerged.filter((time) => at - time < MINUTE_MS);
      const owed = (key: string, target: Target, status: CommitStatus) => !stopped.has(target.repo) && given.get(key)?.said !== JSON.stringify(status) && dropped.get(key) !== JSON.stringify(status) && (waiting.get(key)?.until ?? 0) <= at;
      // Read again once its turn is taken, since a review may have set the context while the pass ran:
      // a settled word stands only while GitHub still has the pending status it settles.
      const still = (key: string, entry: Due) => (entry.over === undefined ? wanted(entry.target) : given.get(key) === entry.over ? entry : null);
      const queue = [...due].filter(([key, { target, status }]) => owed(key, target, status)).toSorted(([a], [b]) => Number(later.has(a)) - Number(later.has(b)));
      // Counted as each goes out, so a context left to the next pass takes none of the minute's room.
      yield* Effect.forEach(
        queue,
        ([key, entry]) =>
          sent.length >= POSTS_PER_MINUTE || (later.has(key) && sentMerged.length >= MERGED_PER_MINUTE)
            ? Effect.void
            : inTurn(key, (lock) =>
                lock.withPermitsIfAvailable(1)(
                  Effect.suspend(() => {
                    const now = still(key, entry);
                    if (now === null || !owed(key, entry.target, now.status)) return Effect.void;
                    sent = [...sent, at];
                    if (later.has(key)) sentMerged = [...sentMerged, at];
                    return post(entry.target, token, now.status, now.reviewed);
                  }),
                ),
              ),
        { discard: true },
      );
      const byRepo = Map.groupBy(due, ([, { target }]) => target.repo);
      for (const [repo, entries] of byRepo) if (entries.every(([key]) => (refusals.get(key) ?? 0) >= FORBIDDEN_TIMES)) stopped.add(repo);
    });

  return ReviewStatus.of({ set, claim, settle, forbidden: Effect.sync(() => [...stopped]) });
});

export const layer = Layer.effect(ReviewStatus, make);
