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

// What people say back on GitHub, read once a pass, and the line comments reviews left, by finding.
// For each repository the pass names, the comments changed since the last read: line comments and
// the pull request's own conversation, at most 3 pages of 100 each, oldest change first, each sent
// with the last ETag, so a list that hasn't changed costs nothing against the hourly budget. A
// repository the pass doesn't name keeps its place until it does; one that posts gets its place as
// soon as that's seen, open pull request or not; one that stops posting loses it, so reading starts
// from now when it posts again; and no read goes back more than 7 days.
// A comment whose whole text is a review command (reviewCommand.ts), not a bot's, is kept once,
// whatever edits follow, and waits up to an hour to be acted on:
// - On a pull request the pass's list, read whole, doesn't hold, or within 10 minutes of one a
//   command started a review of, or once a review of the pull request's head and base as it is
//   now finished after the comment was made, it's done with. A pull request counts as closed only
//   on a pass after the one that read the command, since it may have opened after the pass listed
//   them. A person has one waiting a pull request; more are kept only as acted on.
// - Otherwise GitHub is asked, then, whether its author can write to the repository: once a person
//   a repository a pass, at most 20 people a pass and 30 seconds of asking, those GitHub calls the
//   repository's own first and those whose ask failed last time after everyone. A limit ends the
//   asking for the pass; another failure skips that person, and three end it. That order is all
//   the comment's own word decides.
// - A writer's is marked started before the review starts, so a crash never starts a second, and
//   one the review couldn't start for now (reviews paused, one running, GitHub away) waits again.
//   The account may turn its review away once, and it waits again; the second time it's done.
//   One the day's limit refuses is done.
// Kept in `.server/review-replies.json`, owner-only, and in memory as last written, since nothing
// else writes it. Past 500 commands, the oldest that are done go
// first, those of people GitHub said can't write before the rest. One waiting, one started in the
// last 10 minutes, and one GitHub said a writer made are never dropped for room, so strangers never
// push out a writer's, and a person has at most one waiting a pull request. A file from a newer server is left as it is,
// and nothing is read until it's gone; one that can't be read starts again from now.

const VERSION = 1;
const PAGES = 3;
const PAGE_SIZE = 100;
const DAY_MS = 24 * 3_600_000;
const READ_BACK_MS = 7 * DAY_MS;
// A place older than READ_BACK_MS moves to this far back, so the next reads ask the same address.
const READ_FROM_MS = 6 * DAY_MS;
const COMMAND_WAITS_MS = 3_600_000;
const COMMAND_GAP_MS = 10 * 60_000;
const COMMAND_KEPT_MS = 7 * DAY_MS;
const COMMANDS_KEPT = 500;
const POSTED_KEPT = 2_000;
const ASKED_PER_PASS = 20;
const FAILURES_PER_PASS = 3;
const ASKING_MS = 30_000;
// Write access, as GitHub names it: maintain reads as write.
const WRITES = new Set(["admin", "write"]);
// Who GitHub says a commenter is to the repository, which only orders the asks.
const OWN = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// GitHub's logins, and enterprise-managed users' with an underscore.
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

const Posted = Schema.Struct({ repo: Schema.String, number: Schema.Int, id: Schema.Int, key: Schema.String });
// `comment` is the comment's kind and ID, as `review:<id>` or `issue:<id>`, since GitHub numbers the
// two apart. `said` is when it was last changed as first read (made, or edited into a command), `at` when it was first read, `started` when its review was
// started, and `review` that review's start, by which a review the account turned away is known
// (ReviewRuns.uncounted); `turnedAway` once one was. `refused` once GitHub said its author can't
// write, `allowed` once it said they can, `failed` while the last ask about them failed.
const Command = Schema.Struct({
  comment: Schema.String,
  repo: Schema.String,
  number: Schema.Int,
  login: Schema.String,
  own: Schema.Boolean,
  said: Schema.optionalKey(Schema.String),
  at: Schema.String,
  state: Schema.Literals(["waiting", "started", "done"]),
  started: Schema.optionalKey(Schema.String),
  review: Schema.optionalKey(Schema.String),
  refused: Schema.optionalKey(Schema.Boolean),
  allowed: Schema.optionalKey(Schema.Boolean),
  turnedAway: Schema.optionalKey(Schema.Boolean),
  failed: Schema.optionalKey(Schema.Boolean),
});
type Command = typeof Command.Type;
const RepliesFile = Schema.Struct({
  v: Schema.Literal(VERSION),
  read: Schema.Record(Schema.String, Schema.Struct({ review: Schema.String, issue: Schema.String })),
  posted: Schema.Array(Posted),
  commands: Schema.Array(Command),
});
type State = Omit<typeof RepliesFile.Type, "v">;
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(RepliesFile));
const decodeVersion = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ v: Schema.Number })));
const EMPTY: State = { read: {}, posted: [], commands: [] };

// A comment as GitHub lists it, line comment or conversation. Anything else it holds is ignored.
const Comment = Schema.Struct({
  id: Schema.Int,
  body: Schema.String,
  user: Schema.NullOr(Schema.Struct({ login: Schema.String, type: Schema.String })),
  author_association: Schema.optionalKey(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  html_url: Schema.String,
});
type Comment = typeof Comment.Type;
const decodeComment = Schema.decodeUnknownOption(Comment);
const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));
const decodeReview = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.Int }));
const decodeLeft = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ id: Schema.Int, body: Schema.String })));
const decodePermission = Schema.decodeUnknownOption(Schema.Struct({ permission: Schema.String }));

type Kind = "review" | "issue";
// To the second, as GitHub writes times.
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
// The pull request a comment is on, from its page's address, or null when it's on an issue.
const pullOf = (comment: Comment) => {
  const found = /\/pull\/(\d+)(?:#|\/|$)/.exec(comment.html_url);
  return found === null ? null : Number(found[1]);
};
// Whether a command still matters for itself: waiting, or started in the last 10 minutes.
const live = (command: Command, now: number) => command.state === "waiting" || (command.state === "started" && command.started !== undefined && now - Date.parse(command.started) < COMMAND_GAP_MS);
// The commands kept, at most COMMANDS_KEPT unless more are live or a writer's: the oldest of those
// done with go first, a refused person's before anyone else's. Only a writer's command is ever
// `allowed`, so strangers can't push one out.
const pruned = (commands: ReadonlyArray<Command>, now: number) => {
  const excess = commands.length - COMMANDS_KEPT;
  if (excess <= 0) return commands;
  const who = (command: Command) => `${command.repo} ${command.login}`;
  const refused = new Set(commands.filter((each) => each.refused === true).map(who));
  const order = (command: Command) => (refused.has(who(command)) ? 0 : 1);
  const dropped = new Set(
    commands
      .map((command, index) => ({ command, index }))
      .filter(({ command }) => !live(command, now) && command.allowed !== true)
      .toSorted((a, b) => order(a.command) - order(b.command) || a.index - b.index)
      .slice(0, excess)
      .map(({ index }) => index),
  );
  return commands.filter((_, index) => !dropped.has(index));
};
const waiting = (command: Command): Command => {
  const { started: _, review: __, ...rest } = command;
  return { ...rest, state: "waiting" };
};

// What a pass gives a read: the repositories that post, those of them to read now (with an open
// pull request), the open pull requests as `repo#number`, the repositories whose list was read
// whole, the starts the account turned away, and when a review of each open pull request's head
// and base as it is now last finished, by `repo#number`.
export type Asking = { readonly posting: ReadonlyArray<string>; readonly reading: ReadonlyArray<string>; readonly open: ReadonlySet<string>; readonly whole: ReadonlySet<string>; readonly dropped: ReadonlySet<string>; readonly answered: ReadonlyMap<string, number> };
// What starting an asked-for review came to: started at `at`; not now, to try again; refused by the
// day's limit (`used`); or not a pull request that can be reviewed (`gone`).
export type Asked = { readonly kind: "started"; readonly at: string } | { readonly kind: "wait" | "used" | "gone" };

export class ReviewReplies extends Context.Service<
  ReviewReplies,
  {
    // Keeps which line comments a GitHub review just left, by finding key: `review` is GitHub's
    // answer to making it, and `placed` each finding's key and the body sent for it. Asks GitHub
    // once, with the owner's sign-in, whoever posted; one that can't be read keeps nothing.
    readonly left: (repo: string, number: number, review: unknown, placed: ReadonlyArray<{ readonly key: string; readonly body: string }>) => Effect.Effect<void>;
    // One read with `token`, and the commands acted on. `start` starts a review someone asked for.
    readonly poll: (token: string, asking: Asking, start: (repo: string, number: number) => Effect.Effect<Asked>) => Effect.Effect<void>;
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

  // The state as last read or written, once read.
  let held: { readonly state: State | null } | null = null;
  // The state, or null when a newer server wrote it. The file is read once; after that, this copy.
  const load = Effect.suspend(() =>
    held !== null
      ? Effect.succeed(held.state)
      : fs.readFileString(path).pipe(
          Effect.map((text): State | null => {
            const version = decodeVersion(text);
            if (Option.isSome(version) && version.value.v > VERSION) return null;
            return Option.match(decodeFile(text), { onNone: () => EMPTY, onSome: ({ v: _, ...state }) => state });
          }),
          Effect.orElseSucceed((): State | null => EMPTY),
          Effect.tap((state) => Effect.sync(() => void (held = { state }))),
        ),
  );
  const save = (state: State, now: number) => {
    const kept: State = { ...state, posted: state.posted.slice(-POSTED_KEPT), commands: pruned(state.commands, now) };
    return fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(writeFileAtomic(fs, path, `${JSON.stringify({ v: VERSION, ...kept })}\n`)),
      Effect.tap(() => Effect.sync(() => void (held = { state: kept }))),
    );
  };
  // Changes the state under the lock and writes it, unless `f` leaves it as it is (null) or a newer
  // server wrote it, which gives none.
  const change = <A>(f: (state: State, now: number) => readonly [State | null, A]) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* load;
        if (state === null) return Option.none<A>();
        const now = yield* Clock.currentTimeMillis;
        const [next, answer] = f(state, now);
        if (next !== null) yield* save(next, now);
        return Option.some(answer);
      }),
    );
  const setCommand = (comment: string, to: (command: Command) => Command) => change((state) => [{ ...state, commands: state.commands.map((each) => (each.comment === comment ? to(each) : each)) }, null]);

  const left = (repo: string, number: number, review: unknown, placed: ReadonlyArray<{ readonly key: string; readonly body: string }>) =>
    Effect.gen(function* () {
      const made = decodeReview(review);
      const token = (yield* github.reach)?.token;
      if (Option.isNone(made) || token === undefined) return;
      const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${repo}/pulls/${number}/reviews/${made.value.id}/comments?per_page=${PAGE_SIZE}`, token));
      const listed = reply.kind === "ok" ? decodeLeft(reply.body) : Option.none();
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
  // short goes on from the last one next time; `full` when all 3 were full. Stops at the first page
  // GitHub doesn't give.
  const listed = (repo: string, kind: Kind, since: string, token: string) =>
    Effect.gen(function* () {
      const comments: Comment[] = [];
      let full = false;
      for (let page = 1; page <= PAGES; page += 1) {
        const url = `repos/${repo}/${kind === "review" ? "pulls" : "issues"}/comments?since=${encodeURIComponent(since)}&sort=updated&direction=asc&per_page=${PAGE_SIZE}&page=${page}`;
        const reply = yield* Effect.promise(() => reader.get(url, token));
        const batch = reply.kind === "ok" ? decodeList(reply.body) : Option.none();
        if (Option.isNone(batch)) break;
        comments.push(...batch.value.flatMap((item) => Option.toArray(decodeComment(item))));
        full = batch.value.length === PAGE_SIZE;
        if (!full) break;
      }
      return { comments, full };
    });

  // The review commands among `comments` not kept before. One from someone who already has one
  // waiting on that pull request is kept as done.
  const commandsIn = (state: State, repo: string, kind: Kind, comments: ReadonlyArray<Comment>, now: number) => {
    const seen = new Set(state.commands.map((each) => each.comment));
    const waits = new Set(state.commands.filter((each) => each.state === "waiting").map((each) => `${each.repo}#${each.number} ${each.login}`));
    return comments.flatMap((comment): ReadonlyArray<Command> => {
      const number = pullOf(comment);
      const author = comment.user;
      const id = `${kind}:${comment.id}`;
      if (number === null || author === null || author.type === "Bot" || !asksForReview(comment.body, slug)) return [];
      if (seen.has(id) || now - Date.parse(comment.created_at) > COMMAND_KEPT_MS || !LOGIN.test(author.login)) return [];
      seen.add(id);
      const who = `${repo}#${number} ${author.login}`;
      const state = waits.has(who) ? "done" : "waiting";
      waits.add(who);
      return [{ comment: id, repo, number, login: author.login, own: OWN.has(comment.author_association ?? ""), said: comment.updated_at, at: new Date(now).toISOString(), state }];
    });
  };

  const read = (repo: string, token: string) =>
    Effect.gen(function* () {
      const begun = yield* change((state, now) => (state.read[repo] !== undefined ? [null, false] : [{ ...state, read: { ...state.read, [repo]: { review: iso(now), issue: iso(now) } } }, true]));
      if (Option.isNone(begun) || begun.value) return;
      for (const kind of ["review", "issue"] as const) {
        const kept = (yield* load)?.read[repo]?.[kind];
        if (kept === undefined) continue;
        const now = yield* Clock.currentTimeMillis;
        const since = Date.parse(kept) < now - READ_BACK_MS ? iso(now - READ_FROM_MS) : kept;
        const { comments, full } = yield* listed(repo, kind, since, token);
        yield* change((state, now) => {
          const commands = commandsIn(state, repo, kind, comments, now);
          const newest = comments.reduce((last, comment) => (Date.parse(comment.updated_at) > Date.parse(last) ? comment.updated_at : last), since);
          // 300 changes at one second would be read again for ever: the next read starts past it.
          const next = full && Date.parse(newest) <= Date.parse(since) ? iso(Date.parse(since) + 1_000) : newest;
          const place = state.read[repo] ?? { review: since, issue: since };
          if (next === place[kind] && commands.length === 0) return [null, null];
          return [{ ...state, read: { ...state.read, [repo]: { ...place, [kind]: next } }, commands: [...state.commands.filter((each) => now - Date.parse(each.at) <= COMMAND_KEPT_MS), ...commands] }, null];
        });
      }
    });

  // Settles what waits before anything is asked: a start the account turned away waits again, the
  // first time; one past its hour, on a pull request no longer open as of a pass after the one
  // that read it (`from` is when this one began), within 10 minutes of a started one, or made before
  // a review of the pull request as it is now finished, is done.
  const settle = (asking: Asking, from: number) =>
    change((state, now) => {
      const retried = state.commands.map((each): Command => {
        if (each.state !== "started" || each.review === undefined || !asking.dropped.has(each.review)) return each;
        return each.turnedAway !== true && now - Date.parse(each.at) <= COMMAND_WAITS_MS ? { ...waiting(each), turnedAway: true } : { ...each, state: "done" };
      });
      const recent = (command: Command) => retried.some((each) => each.state === "started" && each.repo === command.repo && each.number === command.number && each.started !== undefined && now - Date.parse(each.started) < COMMAND_GAP_MS);
      const commands = retried.map((each): Command => {
        if (each.state !== "waiting" || !asking.reading.includes(each.repo)) return each;
        const closed = asking.whole.has(each.repo) && !asking.open.has(`${each.repo}#${each.number}`) && Date.parse(each.at) < from;
        // GitHub gives the time a comment was made to the second, so a review that finished within
        // that second may have been before it, and doesn't count.
        const answered = (asking.answered.get(`${each.repo}#${each.number}`) ?? 0) >= (each.said === undefined ? Date.parse(each.at) : Date.parse(each.said) + 1_000);
        return now - Date.parse(each.at) > COMMAND_WAITS_MS || closed || recent(each) || answered ? { ...each, state: "done" } : each;
      });
      return commands.every((each, index) => each === state.commands[index]) ? [null, null] : [{ ...state, commands }, null];
    });

  const act = (token: string, asking: Asking, start: (repo: string, number: number) => Effect.Effect<Asked>, from: number) =>
    Effect.gen(function* () {
      yield* settle(asking, from);
      const queue = ((yield* load)?.commands ?? []).filter((each) => each.state === "waiting" && asking.reading.includes(each.repo)).toSorted((a, b) => Number(a.failed === true) - Number(b.failed === true) || Number(b.own) - Number(a.own) || a.at.localeCompare(b.at));
      // Sets every waiting command of the person who made `command`, in one write.
      const theirs = (command: Command, to: (each: Command) => Command) => change((state) => [{ ...state, commands: state.commands.map((each) => (each.state === "waiting" && each.repo === command.repo && each.login === command.login ? to(each) : each)) }, null]);
      const askingMs = config.timing.askWritersMs ?? ASKING_MS;
      let spent = 0;
      // Who was asked this pass, by repository and login, and whether they can write; null when
      // GitHub's answer failed, which skips them until the next pass.
      const asked = new Map<string, boolean | null>();
      let stopped = false;
      let failures = 0;
      for (const command of queue) {
        const now = yield* Clock.currentTimeMillis;
        const current = (yield* load)?.commands ?? [];
        if (!current.some((each) => each.comment === command.comment && each.state === "waiting")) continue;
        if (current.some((each) => each.state === "started" && each.repo === command.repo && each.number === command.number && each.started !== undefined && now - Date.parse(each.started) < COMMAND_GAP_MS)) {
          yield* setCommand(command.comment, (each) => ({ ...each, state: "done" }));
          continue;
        }
        const who = `${command.repo} ${command.login}`;
        let writes = asked.get(who);
        if (writes === null) continue;
        if (writes === undefined) {
          if (stopped || asked.size >= ASKED_PER_PASS || spent >= askingMs) continue;
          const began = yield* Clock.currentTimeMillis;
          const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${command.repo}/collaborators/${encodeURIComponent(command.login)}/permission`, token));
          spent += (yield* Clock.currentTimeMillis) - began;
          // A limit, or a token GitHub no longer takes, ends the asking for this pass; another
          // failure skips this person, and three end it, so slow failures can't hold the pass long.
          // What's left waits.
          if ((reply.kind === "error" && (reply.status === 403 || reply.status === 429)) || (reply.kind === "refused" && reply.status === 401)) {
            stopped = true;
            continue;
          }
          if (reply.kind === "error") {
            asked.set(who, null);
            yield* theirs(command, (each) => ({ ...each, failed: true }));
            failures += 1;
            if (failures >= FAILURES_PER_PASS) stopped = true;
            continue;
          }
          writes = reply.kind === "ok" && Option.match(decodePermission(reply.body), { onNone: () => false, onSome: ({ permission }) => WRITES.has(permission) });
          asked.set(who, writes);
        }
        if (!writes) {
          yield* theirs(command, ({ failed: _, ...each }) => ({ ...each, state: "done", refused: true }));
          continue;
        }
        yield* setCommand(command.comment, ({ failed: _, ...each }) => ({ ...each, state: "started", started: new Date(now).toISOString(), allowed: true }));
        const outcome = yield* start(command.repo, command.number);
        yield* setCommand(command.comment, (each) => (outcome.kind === "started" ? { ...each, review: outcome.at } : outcome.kind === "wait" ? waiting(each) : { ...each, state: "done" }));
      }
    });

  const poll = (token: string, asking: Asking, start: (repo: string, number: number) => Effect.Effect<Asked>) =>
    Effect.gen(function* () {
      const from = yield* Clock.currentTimeMillis;
      // A repository that stopped posting loses its place, so reading starts from now when it posts
      // again, and one that posts gets one now, so a command on a pull request it opens later counts.
      yield* change((state, now) => {
        const kept = Object.fromEntries(Object.entries(state.read).filter(([repo]) => asking.posting.includes(repo)));
        const added = asking.posting.filter((repo) => kept[repo] === undefined);
        const read = { ...kept, ...Object.fromEntries(added.map((repo) => [repo, { review: iso(now), issue: iso(now) }])) };
        return added.length === 0 && Object.keys(kept).length === Object.keys(state.read).length ? [null, null] : [{ ...state, read }, null];
      });
      for (const repo of asking.reading) yield* read(repo, token);
      yield* act(token, asking, start, from);
      // The ETags kept are this read's.
      reader.prune();
    }).pipe(Effect.ignore);

  return ReviewReplies.of({ left, poll });
});

export const layer = Layer.effect(ReviewReplies, make);
