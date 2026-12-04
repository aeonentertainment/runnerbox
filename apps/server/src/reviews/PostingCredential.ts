import { GitHubRepositoryName } from "@runnerbox/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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
// account changes (before any further use, and within 10 seconds otherwise), or GitHub refuses a
// write made with it.

// How long before its end a pass is let go, so a write never goes out with one about to expire.
const LET_GO_BEFORE_MS = 5 * 60_000;
// GitHub's installation tokens last an hour, so a relay's later `expiresAt` isn't believed.
const LONGEST_PASS_MS = 60 * 60_000;
// After the relay gave no pass, doesn't offer them, or GitHub refused one, the owner's sign-in is
// used this long before the relay is asked again, so a refusal costs one request in ten minutes.
// Tests may shorten it (QueueConfig's `askRelayAgainMs`).
const ASK_AGAIN_MS = 10 * 60_000;
const SWEEP_EVERY = "10 seconds";
// The installation token, before it goes in a header.
const PASS_TOKEN = /^[\x21-\x7e]{1,1024}$/;
const isRepositoryName = Schema.is(GitHubRepositoryName);

// `fallback` says why the owner's sign-in was used when the bot was to post: the relay offers
// passes but gave none, or GitHub refused the one it gave. `chosen` is true when the owner's own
// setup rules the relay out: the machine isn't linked, or the owner turned its GitHub access off.
// That's a change of who posts, unlike a relay or GitHub failing on its own.
export type Poster = { readonly by: "bot" | "owner"; readonly token: string; readonly fallback: string | null; readonly chosen: boolean };

// GitHub's answer to a token it won't take for this, or a token without the permission.
export const refusesToken = (reply: GitHubReply) => (reply.kind === "refused" && reply.status === 401) || (reply.kind === "error" && reply.status === 403);

export class PostingCredential extends Context.Service<
  PostingCredential,
  {
    // What a write about `repo` goes out with, given the owner's token of the moment.
    readonly of: (repo: string, ownerToken: string) => Effect.Effect<Poster>;
    // Says GitHub refused a write made with `poster`: a pass is dropped, and the repository goes
    // without one for a while. Nothing for the owner's token.
    readonly refused: (repo: string, poster: Poster) => Effect.Effect<void>;
    // One write with what `of` picks. A pass GitHub refuses is dropped and the write is made once
    // more with the owner's token, so a pass GitHub won't take never stops a write. `poster` is what
    // the answer came with.
    readonly write: (repo: string, ownerToken: string, send: (token: string) => Promise<GitHubReply>) => Effect.Effect<{ readonly reply: GitHubReply; readonly poster: Poster }>;
  }
>()("runnerbox/server/reviews/PostingCredential") {}

const make = Effect.gen(function* () {
  const relayGitHub = yield* RelayGitHub.RelayGitHub;
  const askAgainMs = (yield* QueueConfig).timing.askRelayAgainMs ?? ASK_AGAIN_MS;
  const lock = yield* Semaphore.make(1);
  // The relay and account the held passes were given for, by RelayTarget's `key`.
  let heldFor: string | null = null;
  const passes = new Map<string, { readonly token: string; readonly until: number }>();
  const without = new Map<string, { readonly until: number; readonly fallback: string | null }>();
  const drop = () => {
    heldFor = null;
    passes.clear();
    without.clear();
  };
  const owner = (ownerToken: string, fallback: string | null, chosen = false): Poster => ({ by: "owner", token: ownerToken, fallback, chosen });
  const bot = (token: string): Poster => ({ by: "bot", token, fallback: null, chosen: false });

  // A pass for `repo`, or why there's none: null when the relay doesn't offer them, which isn't a
  // fallback but the normal case without the bot.
  const ask = (target: RelayGitHub.RelayTarget, repo: string) =>
    Effect.gen(function* () {
      const ready = yield* relayGitHub.ready(target, "pass");
      if (ready.kind === "not_offered") return { kind: "none", code: null } as const;
      if (ready.kind === "signed_out") return yield* Effect.fail("signed_out");
      const proof = yield* relayGitHub.prove(target, { typ: "pass", repository: repo });
      const answer = yield* Effect.tryPromise({ try: (signal) => ready.relay.githubPass(proof, ready.token, signal), catch: RelayGitHub.codeOf });
      const now = yield* Clock.currentTimeMillis;
      const until = Math.min(Date.parse(answer.expiresAt), now + LONGEST_PASS_MS) - LET_GO_BEFORE_MS;
      if (answer.repository.toLowerCase() !== repo.toLowerCase() || !PASS_TOKEN.test(answer.token) || !(until > now)) return yield* Effect.fail("unexpected_answer");
      return { kind: "pass", token: answer.token, until } as const;
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.catch((error) => Effect.succeed({ kind: "none", code: typeof error === "string" ? error : "relay_unreachable" } as const)),
    );

  const of = (repo: string, ownerToken: string) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const target = yield* relayGitHub.target;
        if (target === null) {
          drop();
          return owner(ownerToken, null, true);
        }
        if (!isRepositoryName(repo)) return owner(ownerToken, null);
        if (heldFor !== target.key) drop();
        heldFor = target.key;
        const name = repo.toLowerCase();
        const now = yield* Clock.currentTimeMillis;
        const held = passes.get(name);
        if (held !== undefined && held.until > now) return bot(held.token);
        passes.delete(name);
        const waiting = without.get(name);
        if (waiting !== undefined && waiting.until > now) return owner(ownerToken, waiting.fallback);
        const got = yield* ask(target, repo);
        if (got.kind === "pass") {
          without.delete(name);
          passes.set(name, { token: got.token, until: got.until });
          return bot(got.token);
        }
        const fallback = got.code === null ? null : `The linked relay gave no bot pass for this repository (${RelayGitHub.loggable(got.code)}), so this was posted under the owner's GitHub sign-in.`;
        if (got.code !== null) yield* Effect.logWarning(`Bot passes: the relay gave none (${RelayGitHub.loggable(got.code)}); posting under the owner's sign-in.`);
        without.set(name, { until: (yield* Clock.currentTimeMillis) + askAgainMs, fallback });
        return owner(ownerToken, fallback);
      }),
    );

  const refused = (repo: string, poster: Poster) =>
    poster.by === "owner"
      ? Effect.void
      : lock.withPermits(1)(
          Effect.gen(function* () {
            const name = repo.toLowerCase();
            if (passes.get(name)?.token === poster.token) passes.delete(name);
            without.set(name, { until: (yield* Clock.currentTimeMillis) + askAgainMs, fallback: "GitHub refused the bot pass the linked relay gave for this repository, so this was posted under the owner's GitHub sign-in." });
            yield* Effect.logWarning("Bot passes: GitHub refused a pass; posting under the owner's sign-in.");
          }),
        );

  const write = (repo: string, ownerToken: string, send: (token: string) => Promise<GitHubReply>) =>
    Effect.gen(function* () {
      const poster = yield* of(repo, ownerToken);
      const reply = yield* Effect.promise(() => send(poster.token));
      if (poster.by === "owner" || !refusesToken(reply)) return { reply, poster };
      yield* refused(repo, poster);
      const instead = yield* of(repo, ownerToken);
      return { reply: yield* Effect.promise(() => send(instead.token)), poster: instead };
    });

  // Held passes go once the link, consent or account they were given under is gone, even with no write to notice.
  const sweep = lock.withPermits(1)(
    Effect.gen(function* () {
      if (heldFor === null) return;
      if ((yield* relayGitHub.target)?.key !== heldFor) drop();
    }),
  );
  yield* Effect.forkScoped(Effect.forever(Effect.sleep(SWEEP_EVERY).pipe(Effect.andThen(sweep))));
  return PostingCredential.of({ of, refused, write });
});

export const layer = Layer.effect(PostingCredential, make);
