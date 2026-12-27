import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as GitHub from "../github/GitHub.ts";
import { createGitHubReader } from "../github/githubReader.ts";
import { githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { asksForReview } from "./reviewCommand.ts";

// What people say back on GitHub, read once a pass. For each repository the pass names, the comments
// changed since the last read: line comments and the pull request's own conversation, at most 3
// pages of 100 each. Two requests a repository a pass, however many pull requests are open, each
// sent with the last ETag, so a list that hasn't changed costs nothing against the hourly budget.
// A repository the pass doesn't name keeps its place until it does.
// - A comment whose whole text is a review command (reviewCommand.ts), from someone GitHub says can
//   write to the repository when it's read, starts a review, counted toward the day's limit like
//   the pass's own. Bots never count. A comment is acted on once: it's marked before anything is
//   asked of GitHub, so an edit, a restart or a crash in between never acts on it again, and one
//   made more than a week ago is never acted on. A pull request a command started a review of in
//   the last 10 minutes starts no other.
// - A reply to a finding left on its lines is kept, for answering. Nothing reads its words yet.
// Kept in `.server/review-replies.json`, owner-only: where each repository's reading got to, which
// started at the first read, so nothing said before is acted on; the line comments the reviews left,
// by finding; the commands acted on; the replies kept. A file from a newer server is left as it is,
// and nothing is read until it's gone. One that can't be read starts again from now.

const VERSION = 1;
const PAGES = 3;
const PAGE_SIZE = 100;
const COMMAND_GAP_MS = 10 * 60_000;
const COMMAND_KEPT_MS = 7 * 24 * 3_600_000;
const POSTED_KEPT = 2_000;
const REPLIES_KEPT = 200;
// Write access, as GitHub names it: maintain reads as write.
const WRITES = new Set(["admin", "write"]);

const Posted = Schema.Struct({ repo: Schema.String, number: Schema.Int, id: Schema.Int, key: Schema.String });
// `comment` is the comment's kind and ID, as `review:<id>` or `issue:<id>`, since GitHub numbers the two apart.
const Command = Schema.Struct({ comment: Schema.String, repo: Schema.String, number: Schema.Int, at: Schema.String, started: Schema.Boolean });
const Reply = Schema.Struct({ repo: Schema.String, number: Schema.Int, id: Schema.Int, inReplyTo: Schema.Int, key: Schema.String, author: Schema.String, at: Schema.String });
const RepliesFile = Schema.Struct({
  v: Schema.Literal(VERSION),
  read: Schema.Record(Schema.String, Schema.Struct({ review: Schema.String, issue: Schema.String })),
  posted: Schema.Array(Posted),
  commands: Schema.Array(Command),
  replies: Schema.Array(Reply),
});
type State = Omit<typeof RepliesFile.Type, "v">;
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(RepliesFile));
const decodeVersion = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ v: Schema.Number })));
const EMPTY: State = { read: {}, posted: [], commands: [], replies: [] };

// A comment as GitHub lists it, line comment or conversation. Anything else it holds is ignored.
const Comment = Schema.Struct({
  id: Schema.Int,
  body: Schema.String,
  user: Schema.NullOr(Schema.Struct({ login: Schema.String, type: Schema.String })),
  created_at: Schema.String,
  updated_at: Schema.String,
  html_url: Schema.String,
  in_reply_to_id: Schema.optionalKey(Schema.Int),
});
type Comment = typeof Comment.Type;
const decodeComment = Schema.decodeUnknownOption(Comment);
const decodeReview = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.Int }));
const decodePermission = Schema.decodeUnknownOption(Schema.Struct({ permission: Schema.String }));
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

type Kind = "review" | "issue";
// The pull request a comment is on, from its page's address, or null when it's on an issue.
const pullOf = (comment: Comment) => {
  const found = /\/pull\/(\d+)(?:#|\/|$)/.exec(comment.html_url);
  return found === null ? null : Number(found[1]);
};

export class ReviewReplies extends Context.Service<
  ReviewReplies,
  {
    // Keeps which line comments a GitHub review just left, by finding key: `review` is GitHub's
    // answer to making it, and `placed` each finding's key and the body sent for it. Asks GitHub
    // once, with the owner's sign-in, whoever posted; one that can't be read keeps nothing.
    readonly left: (repo: string, number: number, review: unknown, placed: ReadonlyArray<{ readonly key: string; readonly body: string }>) => Effect.Effect<void>;
    // One read of `repos` with `token`. `start` starts a review someone asked for, and says whether it did.
    // A repository left out keeps its place.
    readonly poll: (token: string, repos: ReadonlyArray<string>, start: (repo: string, number: number) => Effect.Effect<boolean>) => Effect.Effect<void>;
  }
>()("runnerbox/server/reviews/ReviewReplies") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const config = yield* QueueConfig;
  const github = yield* GitHub.GitHub;
  const slug = config.app?.slug ?? null;
  const path = join(serverDir, "review-replies.json");
  const lock = yield* Semaphore.make(1);
  const reader = createGitHubReader(config.apiBase);

  // The state, or null when a newer server wrote it.
  const load = fs.readFileString(path).pipe(
    Effect.map((text): State | null => {
      const version = decodeVersion(text);
      if (Option.isSome(version) && version.value.v > VERSION) return null;
      return Option.match(decodeFile(text), { onNone: () => EMPTY, onSome: ({ v: _, ...state }) => state });
    }),
    Effect.orElseSucceed((): State | null => EMPTY),
  );
  const save = (state: State) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: VERSION, ...state, posted: state.posted.slice(-POSTED_KEPT), replies: state.replies.slice(-REPLIES_KEPT) })}\n`)),
    );
  // Changes the state under the lock and writes it, unless `f` leaves it as it is (null) or a newer
  // server wrote it, which gives none.
  const change = <A>(f: (state: State, now: number) => readonly [State | null, A]) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* load;
        if (state === null) return Option.none<A>();
        const [next, answer] = f(state, yield* Clock.currentTimeMillis);
        if (next !== null) yield* save(next);
        return Option.some(answer);
      }),
    );
  const get = <A>(url: string, token: string, decode: (body: unknown) => Option.Option<A>) =>
    Effect.promise(() => githubRequest(config.apiBase, "GET", url, token)).pipe(Effect.map((reply) => (reply.kind === "ok" ? decode(reply.body) : Option.none<A>())));

  const left = (repo: string, number: number, review: unknown, placed: ReadonlyArray<{ readonly key: string; readonly body: string }>) =>
    Effect.gen(function* () {
      const made = decodeReview(review);
      const token = (yield* github.reach)?.token;
      if (Option.isNone(made) || token === undefined) return;
      const listed = yield* get(`repos/${repo}/pulls/${number}/reviews/${made.value.id}/comments?per_page=${PAGE_SIZE}`, token, Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ id: Schema.Int, body: Schema.String }))));
      if (Option.isNone(listed)) return;
      // Matched by the body sent, which names the finding; two alike take the comments in order.
      const unmatched = [...listed.value];
      const posted = placed.flatMap(({ key, body }) => {
        const at = unmatched.findIndex((comment) => comment.body === body);
        const [match] = at === -1 ? [] : unmatched.splice(at, 1);
        return match === undefined ? [] : [{ repo, number, id: match.id, key }];
      });
      if (posted.length > 0) yield* change((state) => [{ ...state, posted: [...state.posted, ...posted] }, null]);
    }).pipe(Effect.ignore);

  // Up to 3 pages of one kind of comment changed since `since`, oldest change first, so a read cut
  // short goes on from the last one next time. Stops at the first page GitHub doesn't give.
  const listed = (repo: string, kind: Kind, since: string, token: string) =>
    Effect.gen(function* () {
      const found: Comment[] = [];
      for (let page = 1; page <= PAGES; page += 1) {
        const url = `repos/${repo}/${kind === "review" ? "pulls" : "issues"}/comments?since=${encodeURIComponent(since)}&sort=updated&direction=asc&per_page=${PAGE_SIZE}&page=${page}`;
        const reply = yield* Effect.promise(() => reader.get(url, token));
        const batch = reply.kind === "ok" ? Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(reply.body) : Option.none();
        if (Option.isNone(batch)) break;
        found.push(...batch.value.flatMap((item) => Option.toArray(decodeComment(item))));
        if (batch.value.length < PAGE_SIZE) break;
      }
      return found;
    });

  type Asked = { readonly repo: string; readonly number: number; readonly login: string; readonly comment: string };
  // What one read of `repo` found: where it got to, the commands to act on, and the replies to keep.
  const weigh = (state: State, repo: string, kind: Kind, comments: ReadonlyArray<Comment>, now: number) => {
    const ours = new Set(state.posted.filter((each) => each.repo === repo).map((each) => each.id));
    const keyOf = new Map(state.posted.filter((each) => each.repo === repo).map((each) => [each.id, each.key]));
    const seen = new Set(state.commands.map((each) => each.comment));
    const replied = new Set(state.replies.map((each) => each.id));
    const asked: Asked[] = [];
    const commands: Array<typeof Command.Type> = [];
    const replies: Array<typeof Reply.Type> = [];
    for (const comment of comments) {
      const number = pullOf(comment);
      const author = comment.user;
      if (number === null || author === null || author.type === "Bot" || (kind === "review" && ours.has(comment.id))) continue;
      const id = `${kind}:${comment.id}`;
      if (asksForReview(comment.body, slug)) {
        if (seen.has(id) || now - Date.parse(comment.created_at) > COMMAND_KEPT_MS || !LOGIN.test(author.login)) continue;
        seen.add(id);
        commands.push({ comment: id, repo, number, at: new Date(now).toISOString(), started: false });
        asked.push({ repo, number, login: author.login, comment: id });
      } else if (kind === "review" && comment.in_reply_to_id !== undefined && !replied.has(comment.id)) {
        const key = keyOf.get(comment.in_reply_to_id);
        if (key === undefined) continue;
        replied.add(comment.id);
        replies.push({ repo, number, id: comment.id, inReplyTo: comment.in_reply_to_id, key, author: author.login, at: comment.created_at });
      }
    }
    const newest = comments.reduce((last, comment) => (Date.parse(comment.updated_at) > Date.parse(last) ? comment.updated_at : last), state.read[repo]?.[kind] ?? new Date(0).toISOString());
    return { newest, asked, commands, replies };
  };

  const poll = (token: string, repos: ReadonlyArray<string>, start: (repo: string, number: number) => Effect.Effect<boolean>) =>
    Effect.gen(function* () {
      const asked: Asked[] = [];
      for (const repo of repos) {
        const begun = yield* change((state, now) => {
          if (state.read[repo] !== undefined) return [null, false] as const;
          // In GitHub's own form, to the second.
          const at = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
          return [{ ...state, read: { ...state.read, [repo]: { review: at, issue: at } } }, true] as const;
        });
        if (Option.isNone(begun) || begun.value) continue;
        for (const kind of ["review", "issue"] as const) {
          const from = yield* load;
          const since = from?.read[repo]?.[kind];
          if (since === undefined) continue;
          const comments = yield* listed(repo, kind, since, token);
          if (comments.length === 0) continue;
          // Marked as acted on before GitHub is asked anything about them.
          const found = yield* change((state, now) => {
            const weighed = weigh(state, repo, kind, comments, now);
            const read = state.read[repo] ?? { review: since, issue: since };
            return [{ ...state, read: { ...state.read, [repo]: { ...read, [kind]: weighed.newest } }, commands: [...state.commands.filter((each) => now - Date.parse(each.at) <= COMMAND_KEPT_MS), ...weighed.commands], replies: [...state.replies, ...weighed.replies] }, weighed.asked] as const;
          });
          if (Option.isSome(found)) asked.push(...found.value);
        }
      }
      for (const command of asked) {
        const now = yield* Clock.currentTimeMillis;
        const state = yield* load;
        const recent = state?.commands.some((each) => each.started && each.repo === command.repo && each.number === command.number && now - Date.parse(each.at) < COMMAND_GAP_MS) ?? true;
        if (recent) continue;
        const access = yield* get(`repos/${command.repo}/collaborators/${encodeURIComponent(command.login)}/permission`, token, decodePermission);
        if (Option.isNone(access) || !WRITES.has(access.value.permission)) continue;
        if (!(yield* start(command.repo, command.number))) continue;
        yield* change((state) => [{ ...state, commands: state.commands.map((each) => (each.comment === command.comment ? { ...each, started: true } : each)) }, null]);
      }
      // The ETags kept are this read's.
      reader.prune();
    }).pipe(Effect.ignore);

  return ReviewReplies.of({ left, poll });
});

export const layer = Layer.effect(ReviewReplies, make);
