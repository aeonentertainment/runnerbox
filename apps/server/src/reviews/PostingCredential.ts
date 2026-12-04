import { GitHubRepositoryName } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { GitHubReply } from "../github/githubRequest.ts";
import * as RelayGitHub from "../github/RelayGitHub.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";

// The one place that decides which credential a review's writes to GitHub go out with: its summary
// comment, its findings on the changed lines and its status. When the owner let the linked relay
// check this machine's GitHub access and the relay hands out bot passes for the App this server
// signs in through, they go out with a pass for that repository, as the App. Otherwise with the
// owner's own sign-in, as before. Reads always use the owner's sign-in.
// A pass is asked for one repository and kept in memory only, until 5 minutes before the sooner of
// the relay's word on when it ends and an hour after it came, the longest GitHub makes one. It's
// never written to disk or logged, and it's dropped as soon as the link, the consent or the GitHub
// account changes or can't be read (before any further use, and within 10 seconds otherwise), or
// GitHub refuses a write made with it.
// The relay is asked outside any lock, at most once at a time for each repository and four at a
// time in all, so a relay that doesn't answer holds up only the summaries of the repositories it was
// asked about, for 30 seconds at most, waiting for a turn included. A status never waits for it.

// How long before its end a pass is let go, so a write never goes out with one about to expire.
const LET_GO_BEFORE_MS = 5 * 60_000;
// GitHub's installation tokens last an hour, so a relay's later `expiresAt` isn't believed.
const LONGEST_PASS_MS = 60 * 60_000;
// After the relay gave no pass, doesn't offer them, or GitHub refused one, the owner's sign-in is
// used this long before the relay is asked again, so a refusal costs one request in ten minutes.
// Tests may shorten it (QueueConfig's `askRelayAgainMs`).
const ASK_AGAIN_MS = 10 * 60_000;
const ASK_FOR_AT_MOST = "30 seconds";
const ASKS_AT_ONCE = 4;
const SWEEP_EVERY = "10 seconds";
// The installation token, before it goes in a header.
const PASS_TOKEN = /^[\x21-\x7e]{1,1024}$/;
const isRepositoryName = Schema.is(GitHubRepositoryName);
const REFUSED = "GitHub refused the bot pass the linked relay gave for this repository, so this was posted under the owner's GitHub sign-in.";
const UNREADABLE = {
  link_unreadable: "This machine's link to the relay couldn't be read, so this was posted under the owner's GitHub sign-in.",
  sign_in_unreadable: "This server's GitHub sign-in couldn't be read, so no bot pass was asked for and this was posted under the owner's GitHub sign-in.",
} as const;

// `fallback` says why the owner's sign-in was used when the bot was to post: the relay offers
// passes but gave none, GitHub refused the one it gave, or the link or sign-in couldn't be read. `chosen` is
// true when the owner's own setup, read as it is now, rules the relay out: the machine isn't
// linked, or the owner turned its GitHub access off. That's a change of who posts, unlike a relay
// or GitHub failing on its own, or a link or sign-in that can't be read.
export type Poster = { readonly by: "bot" | "owner"; readonly token: string; readonly fallback: string | null; readonly chosen: boolean };

// GitHub's answer to a pass it won't take for this: a token it doesn't know (401), one without the
// permission (403), or one that can't see the repository (404), as when the relay gave a pass for
// another repository or the App was taken off a private one. Only asked of a write made with a
// pass: the owner's own 404 is GitHub's answer about the thing written to.
export const refusesToken = (reply: GitHubReply) => (reply.kind === "refused" && (reply.status === 401 || reply.status === 404)) || (reply.kind === "error" && reply.status === 403);

export class PostingCredential extends Context.Service<
  PostingCredential,
  {
    // What a review's comment and findings on `repo` go out with, given the owner's token of the
    // moment. Waits for the ask of the relay about `repo` that's under way, or starts one, but
    // never for an ask about any other repository.
    readonly of: (repo: string, ownerToken: string) => Effect.Effect<Poster>;
    // Says GitHub refused a write made with `poster`: a pass is dropped, and the repository goes
    // without one for a while. Nothing for the owner's token.
    readonly refused: (repo: string, poster: Poster) => Effect.Effect<void>;
    // One status write, which never waits on the relay: as the App with a pass in hand, else with
    // the owner's token now while a pass is asked for the next write. A pass GitHub refuses is
    // dropped and the write is made once more with the owner's token, so a pass GitHub won't take
    // never stops a write. `poster` is what the answer came with.
    readonly write: (repo: string, ownerToken: string, send: (token: string) => Promise<GitHubReply>) => Effect.Effect<{ readonly reply: GitHubReply; readonly poster: Poster }>;
  }
>()("runnerbox/server/reviews/PostingCredential") {}

type Got = { readonly kind: "pass"; readonly token: string; readonly until: number } | { readonly kind: "none"; readonly code: string | null };
// What a write about a repository can go out with now, or the ask of the relay a pass may come from.
type InHand = { readonly kind: "poster"; readonly poster: Poster } | { readonly kind: "asking"; readonly asked: Deferred.Deferred<void> };

const make = Effect.gen(function* () {
  const relayGitHub = yield* RelayGitHub.RelayGitHub;
  const askAgainMs = (yield* QueueConfig).timing.askRelayAgainMs ?? ASK_AGAIN_MS;
  const scope = yield* Effect.scope;
  const turns = yield* Semaphore.make(ASKS_AT_ONCE);
  // The relay and account the held passes were given for, by RelayTarget's `key`.
  let heldFor: string | null = null;
  // Counts the drops, so an ask under way when the passes were dropped keeps nothing it gets.
  let generation = 0;
  const passes = new Map<string, { readonly token: string; readonly until: number }>();
  const without = new Map<string, { readonly until: number; readonly fallback: string | null }>();
  // The ask under way for each repository, which every summary waiting on that repository shares.
  const asking = new Map<string, Deferred.Deferred<void>>();
  const drop = () => {
    generation += 1;
    heldFor = null;
    passes.clear();
    without.clear();
    asking.clear();
  };
  const owner = (ownerToken: string, fallback: string | null, chosen = false): Poster => ({ by: "owner", token: ownerToken, fallback, chosen });
  const bot = (token: string): Poster => ({ by: "bot", token, fallback: null, chosen: false });
  const now = (chose: Poster): InHand => ({ kind: "poster", poster: chose });

  // A pass for `repo`, or why there's none: null when the relay doesn't offer them, which isn't a
  // fallback but the normal case without the bot. The 30 seconds include waiting for a turn.
  const ask = (target: RelayGitHub.RelayTarget, repo: string): Effect.Effect<Got> =>
    turns.withPermits(1)(Effect.gen(function* () {
      const ready = yield* relayGitHub.ready(target, "pass");
      if (ready.kind === "not_offered") return { kind: "none", code: null } as const;
      if (ready.kind === "signed_out") return yield* Effect.fail("signed_out");
      const proof = yield* relayGitHub.prove(target, { typ: "pass", repository: repo });
      const answer = yield* Effect.tryPromise({ try: (signal) => ready.relay.githubPass(proof, ready.token, signal), catch: RelayGitHub.codeOf });
      const at = yield* Clock.currentTimeMillis;
      const until = Math.min(Date.parse(answer.expiresAt), at + LONGEST_PASS_MS) - LET_GO_BEFORE_MS;
      if (answer.repository.toLowerCase() !== repo.toLowerCase() || !PASS_TOKEN.test(answer.token) || !(until > at)) return yield* Effect.fail("unexpected_answer");
      return { kind: "pass", token: answer.token, until } as const;
    })).pipe(
      Effect.timeout(ASK_FOR_AT_MOST),
      Effect.catch((error) => Effect.succeed({ kind: "none", code: typeof error === "string" ? error : "relay_unreachable" } as const)),
    );

  // Keeps what an ask got, unless the passes were dropped while it was under way.
  const keep = (name: string, from: number, got: Got) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      if (from !== generation) return;
      asking.delete(name);
      if (got.kind === "pass") {
        without.delete(name);
        passes.set(name, { token: got.token, until: got.until });
        return;
      }
      const fallback = got.code === null ? null : `The linked relay gave no bot pass for this repository (${RelayGitHub.loggable(got.code)}), so this was posted under the owner's GitHub sign-in.`;
      without.set(name, { until: at + askAgainMs, fallback });
      if (got.code !== null) yield* Effect.logWarning(`Bot passes: the relay gave none (${RelayGitHub.loggable(got.code)}); posting under the owner's sign-in.`);
    });

  // From the clock's read to the return nothing yields, so two writes can't both start an ask for
  // one repository. With `start` false, no ask is started or waited on.
  const inHand = (repo: string, ownerToken: string, start: boolean) =>
    Effect.gen(function* () {
      const target = yield* Effect.result(relayGitHub.target);
      // A link or sign-in that can't be read isn't the owner's choice: no pass is used, and nothing moves.
      if (Result.isFailure(target)) {
        drop();
        return now(owner(ownerToken, UNREADABLE[target.failure]));
      }
      const read = target.success;
      if (read === null) {
        drop();
        return now(owner(ownerToken, null, true));
      }
      if (!isRepositoryName(repo)) return now(owner(ownerToken, null));
      const at = yield* Clock.currentTimeMillis;
      if (heldFor !== read.key) drop();
      heldFor = read.key;
      const name = repo.toLowerCase();
      const held = passes.get(name);
      if (held !== undefined && held.until > at) return now(bot(held.token));
      passes.delete(name);
      const waiting = without.get(name);
      if (waiting !== undefined && waiting.until > at) return now(owner(ownerToken, waiting.fallback));
      if (!start) return now(owner(ownerToken, null));
      const under = asking.get(name);
      if (under !== undefined) return { kind: "asking", asked: under } satisfies InHand;
      const asked = Deferred.makeUnsafe<void>();
      asking.set(name, asked);
      const from = generation;
      yield* ask(read, repo).pipe(
        Effect.flatMap((got) => keep(name, from, got)),
        Effect.ensuring(Deferred.succeed(asked, undefined)),
        Effect.forkIn(scope),
      );
      return { kind: "asking", asked } satisfies InHand;
    });

  const of = (repo: string, ownerToken: string) =>
    Effect.gen(function* () {
      const first = yield* inHand(repo, ownerToken, true);
      if (first.kind === "poster") return first.poster;
      yield* Deferred.await(first.asked);
      const after = yield* inHand(repo, ownerToken, false);
      return after.kind === "poster" ? after.poster : owner(ownerToken, null);
    });

  const atOnce = (repo: string, ownerToken: string) => inHand(repo, ownerToken, true).pipe(Effect.map((first) => (first.kind === "poster" ? first.poster : owner(ownerToken, null))));

  const refused = (repo: string, poster: Poster) =>
    poster.by === "owner"
      ? Effect.void
      : Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          const name = repo.toLowerCase();
          if (passes.get(name)?.token === poster.token) passes.delete(name);
          without.set(name, { until: at + askAgainMs, fallback: REFUSED });
          yield* Effect.logWarning("Bot passes: GitHub refused a pass; posting under the owner's sign-in.");
        });

  const write = (repo: string, ownerToken: string, send: (token: string) => Promise<GitHubReply>) =>
    Effect.gen(function* () {
      const poster = yield* atOnce(repo, ownerToken);
      const reply = yield* Effect.promise(() => send(poster.token));
      if (poster.by === "owner" || !refusesToken(reply)) return { reply, poster };
      yield* refused(repo, poster);
      const instead = yield* atOnce(repo, ownerToken);
      return { reply: yield* Effect.promise(() => send(instead.token)), poster: instead };
    });

  // Held passes go once the link, consent or account they were given under is gone or can't be
  // read, even with no write to notice.
  const sweep = Effect.gen(function* () {
    if (heldFor === null) return;
    const target = yield* Effect.option(relayGitHub.target);
    if (Option.isNone(target) || target.value?.key !== heldFor) drop();
  });
  yield* Effect.forkScoped(Effect.forever(Effect.sleep(SWEEP_EVERY).pipe(Effect.andThen(sweep))));
  return PostingCredential.of({ of, refused, write });
});

export const layer = Layer.effect(PostingCredential, make);
