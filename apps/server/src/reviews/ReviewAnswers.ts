import type { ReviewFinding } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { githubRequest } from "../github/githubRequest.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { answerMarker } from "./answerMarker.ts";
import { answerOf, answerPrompt, answerSystemPrompt } from "./answerPrompt.ts";
import * as ReviewLinks from "./links/ReviewLinks.ts";
import { findingKey } from "./openFindings.ts";
import * as PostingCredential from "./PostingCredential.ts";
import { pullToReview } from "./pullRequests.ts";
import { asText } from "./reviewComment.ts";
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
// What answering came to: posted, or found posted; nothing to post; or not now, to try again.
export type Answered = "answered" | "none" | "later";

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
    // Answers `reply` with the owner's `token`. `charge` takes one off the day's limit and says
    // whether there was room. `marking` records, just before the answer is posted, whom it's posted
    // as; when it can't, nothing is posted.
    readonly answer: (token: string, reply: KeptReply, charge: Effect.Effect<boolean>, marking: (as: string) => Effect.Effect<void, unknown>) => Effect.Effect<Answered>;
  }
>()("runnerbox/server/reviews/ReviewAnswers") {}

const make = Effect.gen(function* () {
  const config = yield* QueueConfig;
  const runs = yield* ReviewRuns.ReviewRuns;
  const links = yield* ReviewLinks.ReviewLinks;
  const credential = yield* PostingCredential.PostingCredential;
  const reviews = yield* Reviews.Reviews;
  const memory = yield* ReviewMemory.ReviewMemory;
  const store = yield* ReviewStore.ReviewStore;
  const appLogin = config.app === undefined ? null : `${config.app.slug}[bot]`;
  const get = (path: string, token: string) => Effect.promise(() => githubRequest(config.apiBase, "GET", path, token));

  // The finding a line comment holds, from the newest kept review of the pull request that has it.
  const findingOf = (repo: string, number: number, key: string) =>
    store.list(repo, number).pipe(
      Effect.map((kept) => kept.flatMap((review): ReadonlyArray<ReviewFinding> => [...review.findings, ...(review.carried ?? [])]).find((finding) => findingKey(finding) === key)),
      Effect.orElseSucceed(() => undefined),
    );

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

  const answer = (token: string, reply: KeptReply, charge: Effect.Effect<boolean>, marking: (as: string) => Effect.Effect<void, unknown>) =>
    Effect.gen(function* () {
      const { rules } = yield* reviews.settings;
      if (!rules.inline || !rules.answers) return "none" as const;
      // The reply, still there and still its author's.
      const now = yield* get(`repos/${reply.repo}/pulls/comments/${reply.id}`, token);
      if (now.kind === "error") return "later" as const;
      const read = now.kind === "ok" ? decodeComment(now.body) : Option.none();
      if (Option.isNone(read) || read.value.user?.id !== reply.userId || read.value.in_reply_to_id !== reply.inReplyTo) return "none" as const;
      const access = yield* get(`repos/${reply.repo}/collaborators/${encodeURIComponent(reply.login)}/permission`, token);
      if (access.kind === "error") return "later" as const;
      if (!(access.kind === "ok" && Option.match(decodePermission(access.body), { onNone: () => false, onSome: ({ permission }) => WRITES.has(permission) }))) return "none" as const;
      const thread = yield* threadOf(reply.repo, reply.number, reply.inReplyTo, token);
      if (thread === null) return "later" as const;
      // An answer a crash left unrecorded is there already, by the account it went out under.
      if (reply.as !== undefined) {
        const as = reply.as === "owner" ? yield* get("user", token).pipe(Effect.map((viewer) => (viewer.kind === "ok" ? Option.getOrUndefined(decodeViewer(viewer.body))?.login : undefined))) : reply.as;
        if (as === undefined) return "later" as const;
        if (thread.some((comment) => comment.body.includes(answerMarker(reply.id)) && comment.user?.login === as)) return "answered" as const;
      }
      const finding = yield* findingOf(reply.repo, reply.number, reply.key);
      const pull = yield* get(`repos/${reply.repo}/pulls/${reply.number}`, token);
      if (pull.kind === "error") return "later" as const;
      const open = pull.kind === "ok" ? pullToReview(reply.repo, pull.body) : null;
      if (finding === undefined || open === null || open.state !== "open") return "none" as const;
      if (!(yield* charge)) return "later" as const;
      const remembered = yield* memory.rulesOf(reply.repo).pipe(Effect.orElseSucceed(() => []));
      const said = yield* runs.answerTurn(reply.repo, open.headSha, answerSystemPrompt(rules, remembered.map((rule) => rule.text)), answerPrompt(finding, thread.map((comment) => ({ author: comment.user?.login ?? "ghost", body: comment.body }))));
      const answered = said === null ? Option.none() : answerOf(said);
      if (Option.isNone(answered)) return "none" as const;
      // What the finding rests on must still be fit to show here, as for a review's own words.
      if ((yield* links.allowedNow(reply.repo, (finding.linkedFrom ?? []).map((id) => ({ id })))) !== null) return "none" as const;
      const { verdict, words } = answered.value;
      const lead = verdict === "answered" ? [] : [finding.priority === "P1" ? "**Still open.**" : "**Noted, still open.**", ""];
      const body = [...lead, asText(words), "", `<sub>Answered by RunnerBox. It can't withdraw a finding; the owner can mark it as not a problem.</sub>`, answerMarker(reply.id)].join("\n");
      const poster = yield* credential.of(reply.repo, token);
      yield* marking(poster.by === "bot" && appLogin !== null ? appLogin : "owner");
      const posted = yield* Effect.promise(() => githubRequest(config.apiBase, "POST", `repos/${reply.repo}/pulls/${reply.number}/comments/${reply.inReplyTo}/replies`, poster.token, { body }));
      if (poster.by === "bot" && PostingCredential.refusesToken(posted)) yield* credential.refused(reply.repo, poster);
      return posted.kind === "ok" ? ("answered" as const) : ("none" as const);
    }).pipe(Effect.orElseSucceed(() => "later" as const));

  return ReviewAnswers.of({ answer });
});

export const layer = Layer.effect(ReviewAnswers, make);
