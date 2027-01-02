import type { ReviewFinding } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type GitHubReply, githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { answerMarker } from "./answerMarker.ts";
import { ANSWER_SYSTEM_PROMPT, answerOf, answerPrompt } from "./answerPrompt.ts";
import * as ReviewLinks from "./links/ReviewLinks.ts";
import { dismissedOn, findingKey } from "./openFindings.ts";
import * as PostingCredential from "./PostingCredential.ts";
import { pullToReview } from "./pullRequests.ts";
import { asText, withoutIssueLine } from "./reviewComment.ts";
import * as ReviewMemory from "./ReviewMemory.ts";
import * as ReviewRuns from "./ReviewRuns.ts";
import * as Reviews from "./Reviews.ts";
import * as ReviewStore from "./ReviewStore.ts";

// Answers one reply to a finding a review left on its lines, which ReviewReplies kept once GitHub
// said its author can write. Everything is read again first: the reply, which may be gone or now
// someone else's; its author's write access; the pull request, open, and its head; and the thread.
// One short turn (ReviewRuns.answerTurn) says the finding stands or answers a question; it never
// withdraws or changes one, so no finding, count or status moves. Its words are posted as a reply
// in that thread, escaped like a finding's, after the same check a review's words pass before
// they're posted (ReviewLinks.allowedNow) for what the finding rests on. Each answer carries a
// marker GitHub doesn't show, which ReviewReplies never takes for a person's reply, and by which an
// answer a crash left unrecorded is found again: only one by the account it was posted under.

const PAGES = 3;
const PAGE_SIZE = 100;
const WRITES = new Set(["admin", "write"]);

// A reply kept for answering: the comment, the line comment it answers and that one's finding, and
// its author as GitHub numbers them. `as` once an answer was about to be posted, under the App's
// login or "owner".
export type KeptReply = { readonly repo: string; readonly number: number; readonly id: number; readonly inReplyTo: number; readonly key: string; readonly userId: number; readonly login: string; readonly as?: string };
// What answering came to: posted, or found posted; nothing to post; not now, to try again within
// the hour; `skip`, GitHub failing for this reply, which puts it after the others and counts toward
// the round's three failures; `stop`, no room under the day's limit or a limit from GitHub, which
// ends the round; or `paused`, reviews waiting for the account, which ends the round and counts as a
// try. None of the first four spends a try.
export type Answered = "answered" | "none" | "later" | "skip" | "stop" | "paused";
// What answering asks of its callers: `room` under the day's limit, then `count` once a turn ran;
// `turned` records a turn that ran, toward the 5 a day; `once` says whether the server's own words
// for a standing (what set it, as `basis`) haven't been posted on this finding yet, and records
// them, and `forget` takes the record back when GitHub refused them; `marking` records, just
// before an answer is posted, whom it's posted as, and when it can't, nothing is posted.
export type AnswerHooks = {
  readonly room: Effect.Effect<boolean>;
  readonly count: Effect.Effect<void>;
  readonly turned: Effect.Effect<void, unknown>;
  readonly once: (basis: string) => Effect.Effect<boolean, unknown>;
  readonly forget: (basis: string) => Effect.Effect<void, unknown>;
  readonly marking: (as: string) => Effect.Effect<void, unknown>;
};
// `basis` names what set a closed standing: the review that no longer reports the finding; for a
// dismissed one the owner's rule, however it's found, or when the rule is gone one fixed basis for
// the finding, so a new review never makes the same dismissal new.
type Standing = { readonly kind: "open"; readonly finding: ReviewFinding } | { readonly kind: "fixed" | "dismissed"; readonly finding: ReviewFinding; readonly basis: string } | { readonly kind: "gone" };
// A limit from GitHub, as far as its answer tells, or a token it no longer takes: `stop`; any other
// failure: `skip`.
const failureOf = (reply: GitHubReply): "stop" | "skip" => ((reply.kind === "error" && (reply.status === 403 || reply.status === 429)) || (reply.kind === "refused" && reply.status === 401) ? "stop" : "skip");
// A thread's comments are cut to this each, and the comments between the finding's own and the
// reply to this in all, newest kept, so no thread makes a turn's message large.
const COMMENT_CHARS = 2_000;
const THREAD_CHARS = 20_000;
const cut = <C extends { readonly body: string }>(comment: C): C => (comment.body.length > COMMENT_CHARS ? { ...comment, body: `${comment.body.slice(0, COMMENT_CHARS)}…` } : comment);
// The finding's own comment, the reply, and as many of the newest comments between as fit.
function threadKept<C extends { readonly body: string }>(thread: ReadonlyArray<C>): ReadonlyArray<C> {
  const [root, ...rest] = thread.map(cut);
  const reply = rest.pop();
  if (root === undefined || reply === undefined) return root === undefined ? [] : [root];
  let room = THREAD_CHARS;
  const between: C[] = [];
  for (const comment of rest.toReversed()) {
    if (comment.body.length > room) break;
    room -= comment.body.length;
    between.unshift(comment);
  }
  return [root, ...between, reply];
}

const ReviewComment = Schema.Struct({
  id: Schema.Int,
  body: Schema.String,
  user: Schema.NullOr(Schema.Struct({ id: Schema.Int, login: Schema.String })),
  in_reply_to_id: Schema.optionalKey(Schema.Int),
  created_at: Schema.String,
});
const decodeComment = Schema.decodeUnknownOption(ReviewComment);
const decodeComments = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));
const decodePermission = Schema.decodeUnknownOption(Schema.Struct({ permission: Schema.String }));
const decodeViewer = Schema.decodeUnknownOption(Schema.Struct({ login: Schema.String }));

export class ReviewAnswers extends Context.Service<
  ReviewAnswers,
  {
    // Answers `reply` with the owner's `token`.
    readonly answer: (token: string, reply: KeptReply, hooks: AnswerHooks) => Effect.Effect<Answered>;
  }
>()("runnerbox/server/reviews/ReviewAnswers") {}

const make = Effect.gen(function* () {
  const config = yield* QueueConfig;
  const runs = yield* ReviewRuns.ReviewRuns;
  const links = yield* ReviewLinks.ReviewLinks;
  const credential = yield* PostingCredential.PostingCredential;
  const reviews = yield* Reviews.Reviews;
  const store = yield* ReviewStore.ReviewStore;
  const memory = yield* ReviewMemory.ReviewMemory;
  const appLogin = config.app === undefined ? null : `${config.app.slug}[bot]`;
  const get = (path: string, token: string) => Effect.promise(() => githubRequest(config.apiBase, "GET", path, token));

  // What the newest finished review of the pull request says of the finding `key`: still open
  // (reported or carried), fixed, dismissed by the owner, or nothing. An open one the owner has
  // since marked as not a problem on this pull request (openFindings.dismissedOn) is dismissed, as
  // the next review will find it.
  const standingOf = (repo: string, number: number, key: string) =>
    Effect.gen(function* () {
      const kept = yield* store.list(repo, number);
      const newest = kept.filter((review) => review.state === "done").toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      const is = (finding: ReviewFinding) => findingKey(finding) === key;
      if (newest === undefined) return { kind: "gone" } satisfies Standing;
      const open = [...newest.findings, ...(newest.carried ?? [])].find(is);
      const rules = (yield* memory.rulesOf(repo)).filter((rule) => rule.from?.number === number);
      const ruleOn = (finding: ReviewFinding) => rules.find((each) => dismissedOn(number, [each])(finding));
      if (open !== undefined) {
        const rule = ruleOn(open);
        return rule === undefined ? ({ kind: "open", finding: open } satisfies Standing) : ({ kind: "dismissed", finding: open, basis: `rule:${rule.id}` } satisfies Standing);
      }
      const fixed = (newest.fixed ?? []).find(is);
      if (fixed !== undefined) return { kind: "fixed", finding: fixed, basis: `review:${newest.id}` } satisfies Standing;
      const dismissed = (newest.dismissed ?? []).find(is);
      if (dismissed === undefined) return { kind: "gone" } satisfies Standing;
      const rule = ruleOn(dismissed);
      return { kind: "dismissed", finding: dismissed, basis: rule === undefined ? `dismissed:${key}` : `rule:${rule.id}` } satisfies Standing;
    }).pipe(Effect.orElseSucceed((): Standing => ({ kind: "gone" })));

  // The comments of the thread under line comment `root`, oldest first, or null when GitHub didn't give them.
  const threadOf = (repo: string, number: number, root: number, token: string) =>
    Effect.gen(function* () {
      const found: Array<typeof ReviewComment.Type> = [];
      for (let page = 1; page <= PAGES; page += 1) {
        const reply = yield* get(`repos/${repo}/pulls/${number}/comments?per_page=${PAGE_SIZE}&page=${page}`, token);
        const batch = reply.kind === "ok" ? decodeComments(reply.body) : Option.none();
        if (Option.isNone(batch)) return null;
        found.push(...batch.value.flatMap((item) => Option.toArray(decodeComment(item))).filter((comment) => comment.id === root || comment.in_reply_to_id === root));
        if (batch.value.length < PAGE_SIZE) break;
      }
      return found.toSorted((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
    });

  // Everything an answer rests on, read now: the owner's switches and posting; the reply, still
  // there and its author's by GitHub's numeric ID, and their login as it is now, which is the one
  // asked about; their write access; the pull request, open, and its head; what the newest finished
  // review says of the finding; and whether what it rests on may be shown here. A failure from
  // GitHub is `stop` or `skip` (failureOf), anything else that stops it `none`.
  const check = (token: string, reply: KeptReply) =>
    Effect.gen(function* () {
      const settings = yield* reviews.settings;
      if (!settings.rules.inline || !settings.rules.answers || !settings.post.includes(reply.repo)) return "none" as const;
      const now = yield* get(`repos/${reply.repo}/pulls/comments/${reply.id}`, token);
      if (now.kind === "error") return failureOf(now);
      const read = now.kind === "ok" ? decodeComment(now.body) : Option.none();
      const user = Option.isSome(read) ? read.value.user : null;
      if (Option.isNone(read) || user === null || user.id !== reply.userId || read.value.in_reply_to_id !== reply.inReplyTo) return "none" as const;
      const access = yield* get(`repos/${reply.repo}/collaborators/${encodeURIComponent(user.login)}/permission`, token);
      if (access.kind === "error" || (access.kind === "refused" && access.status === 401)) return failureOf(access);
      if (!(access.kind === "ok" && Option.match(decodePermission(access.body), { onNone: () => false, onSome: ({ permission }) => WRITES.has(permission) }))) return "none" as const;
      const pull = yield* get(`repos/${reply.repo}/pulls/${reply.number}`, token);
      if (pull.kind === "error" || (pull.kind === "refused" && pull.status === 401)) return failureOf(pull);
      const open = pull.kind === "ok" ? pullToReview(reply.repo, pull.body) : null;
      if (open === null || open.state !== "open") return "none" as const;
      const standing = yield* standingOf(reply.repo, reply.number, reply.key);
      if (standing.kind === "gone") return "none" as const;
      if ((yield* links.allowedNow(reply.repo, (standing.finding.linkedFrom ?? []).map((id) => ({ id })))) !== null) return "none" as const;
      return { headSha: open.headSha, standing };
    });

  // Posts `words` as a reply in the thread: the credential first, which may wait on the network, then
  // the last check, then the mark that it's about to go out. The server's own words for a closed
  // standing go out once for what set it (`basis`).
  const post = (token: string, reply: KeptReply, words: ReadonlyArray<string>, hooks: AnswerHooks, basis?: string) =>
    Effect.gen(function* () {
      const poster = yield* credential.of(reply.repo, token);
      // A failure from GitHub here throws the answer away, turn and all: it isn't posted unchecked.
      const last = yield* check(token, reply);
      if (typeof last === "string") return last;
      // An open answer only while the finding is still open; the server's words only for the
      // standing they were made for, once.
      if (basis === undefined ? last.standing.kind !== "open" : !("basis" in last.standing) || last.standing.basis !== basis || !(yield* hooks.once(basis))) return "none" as const;
      const body = [...words, "", "<sub>Answered by RunnerBox.</sub>", answerMarker(reply.id)].join("\n");
      yield* hooks.marking(poster.by === "bot" && appLogin !== null ? appLogin : "owner");
      const posted = yield* Effect.promise(() => githubRequest(config.apiBase, "POST", `repos/${reply.repo}/pulls/${reply.number}/comments/${reply.inReplyTo}/replies`, poster.token, { body }));
      if (poster.by === "bot" && PostingCredential.refusesToken(posted)) yield* credential.refused(reply.repo, poster);
      // Refused outright, the server's words may go out on the next reply; with no answer, or a
      // failure on GitHub's side, never twice.
      const refused = posted.kind === "refused" || (posted.kind === "error" && posted.status !== null && posted.status >= 400 && posted.status < 500);
      if (basis !== undefined && refused) yield* hooks.forget(basis);
      return posted.kind === "ok" ? ("answered" as const) : ("none" as const);
    });

  const answer = (token: string, reply: KeptReply, hooks: AnswerHooks) =>
    Effect.gen(function* () {
      // No room under the day's limit: nothing is read, and the round ends.
      if (!(yield* hooks.room)) return "stop" as const;
      const first = yield* check(token, reply);
      if (typeof first === "string") return first;
      const listed = yield* threadOf(reply.repo, reply.number, reply.inReplyTo, token);
      if (listed === null) return "skip" as const;
      // An answer a crash left unrecorded is there already, by the account it went out under.
      if (reply.as !== undefined) {
        const as = reply.as === "owner" ? yield* get("user", token).pipe(Effect.map((viewer) => (viewer.kind === "ok" ? Option.getOrUndefined(decodeViewer(viewer.body))?.login : undefined))) : reply.as;
        if (as === undefined) return "later" as const;
        if (listed.some((comment) => comment.body.includes(answerMarker(reply.id)) && comment.user?.login === as)) return "answered" as const;
      }
      // The newest review no longer reports it, or the owner dismissed it: said in the server's
      // own words, with no turn, once for what set it.
      if (first.standing.kind === "fixed") return yield* post(token, reply, ["**No longer reported.** The latest review of this pull request doesn't report this finding."], hooks, first.standing.basis);
      if (first.standing.kind === "dismissed") return yield* post(token, reply, ["**Marked as not a problem** by the repository's owner."], hooks, first.standing.basis);
      let finding = first.standing.finding;
      // Read again once the turn has its place in the queue, which may come after a review: the
      // head, the finding and the thread the turn gets are those. The thread runs up to the reply,
      // the one answered; what came after isn't asked. One past what was read, on a pull request with
      // more than 300 line comments, isn't answered on part of it.
      const prepare = Effect.gen(function* () {
        const again = yield* check(token, reply);
        if (typeof again === "string" || again.standing.kind !== "open" || !(yield* hooks.room)) return null;
        const now = yield* threadOf(reply.repo, reply.number, reply.inReplyTo, token);
        const at = now === null ? -1 : now.findIndex((comment) => comment.id === reply.id);
        if (now === null || at === -1) return null;
        finding = again.standing.finding;
        const thread = threadKept(now.slice(0, at + 1));
        // The finding's own comment, RunnerBox's, quotes the issue it names, and an answer reads no issue.
        return { headSha: again.headSha, systemPrompt: ANSWER_SYSTEM_PROMPT, prompt: answerPrompt(finding, thread.map((comment) => ({ author: comment.user?.login ?? "ghost", body: comment.id === reply.inReplyTo ? withoutIssueLine(comment.body) : comment.body }))) };
      }).pipe(Effect.orElseSucceed(() => null));
      if (listed.findIndex((comment) => comment.id === reply.id) === -1) return "none" as const;
      const said = yield* runs.answerTurn(reply.repo, prepare);
      if (said.kind === "paused") return "paused" as const;
      if (said.kind === "unrun" || said.kind === "skipped") return "later" as const;
      yield* hooks.count;
      yield* hooks.turned;
      const answered = said.kind === "said" ? answerOf(said.text) : Option.none();
      if (Option.isNone(answered)) return "none" as const;
      // The server's own line leads either kind: the finding is still open, whatever the words say.
      const lead = finding.priority === "P1" ? "**Still open.**" : "**Noted, still open.**";
      return yield* post(token, reply, [lead, "", asText(answered.value.words)], hooks);
    }).pipe(Effect.orElseSucceed(() => "later" as const));

  return ReviewAnswers.of({ answer });
});

export const layer = Layer.effect(ReviewAnswers, make);
