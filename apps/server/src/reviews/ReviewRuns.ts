import { createHash } from "node:crypto";
import { join } from "node:path";
import { BUILT_IN_ACCOUNT_ID, type MemoryRule, type PullReviews, type Review, type ReviewAccount, ReviewError, type ReviewFinding, type ReviewDiff, type ReviewRules } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AccountStore from "../accounts/AccountStore.ts";
import * as AuthStore from "../auth/AuthStore.ts";
import { newId } from "../auth/secrets.ts";
import * as LocalEndpoint from "../config/LocalEndpoint.ts";
import * as EnvironmentIdentity from "../environment/EnvironmentIdentity.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as GitHub from "../github/GitHub.ts";
import { GITHUB_REQUEST_TIMEOUT_MS, type GitHubReply, githubRequest } from "../github/githubRequest.ts";
import { MAX_EARLIER, type SubmittedReview } from "../mcp/reviewTool.ts";
import { QueueConfig } from "../runners/QueueConfig.ts";
import { Drivers } from "../threads/provider/Drivers.ts";
import { type AccountProblem, ProviderError, type TurnAccount } from "../threads/provider/ProviderAdapter.ts";
import { ACCOUNT_GONE, ACCOUNT_UNAVAILABLE, ACCOUNT_UNCHOSEN, type AccountPause, CHOICE_UNREADABLE, needsChoice, type PauseProblem, pausedSaid } from "./accountPause.ts";
import { makeAccountFile } from "./reviewAccountFile.ts";
import { canReview } from "./reviewDrivers.ts";
import { type FileLines, fetchCommits, keepOnlyCommit, type GitResult, type Listed, listPaths, type Matches, MAX_READ_LINES, readLines, searchLines } from "./gitObjects.ts";
import { plainReplacement } from "./plainReplacement.ts";
import { pullDiff } from "./pullDiff.ts";
import { type Poster, PostingCredential, refusesToken } from "./PostingCredential.ts";
import { type PullToReview, pullToReview } from "./pullRequests.ts";
import * as PullSummaries from "./PullSummaries.ts";
import * as ReviewReplies from "./ReviewReplies.ts";
import { repoDirectory } from "./repoDirectory.ts";
import { readBrief, unreadBrief } from "./reviewBrief.ts";
import { reviewableDiff } from "./reviewableDiff.ts";
import { changedPaths } from "./diffPaths.ts";
import { readRuleFiles, unreadRuleFiles } from "./ruleFiles.ts";
import { withIssueRead, withoutIssues } from "./issues/issueQuote.ts";
import { readPullIssues } from "./issues/pullIssues.ts";
import { quotedRule } from "./ruleQuotes.ts";
import { findingComment, reviewComment } from "./reviewComment.ts";
import { suggestedFix } from "./suggestedFix.ts";
import { anchorOf, commentableLines } from "./diffLines.ts";
import { dismissedOn, earlierOpen, findingKey, openFindings, scoreWith } from "./openFindings.ts";
import { matchesAny } from "./pathPatterns.ts";
import { ACCOUNT_PAUSED, type CommitStatus, didntFinish, LOCAL_SETS_NONE, QUEUED, reviewing, settledStatus, tooLarge } from "./pullStatus.ts";
import { claudeStrategy, type Reading as ClaudeReading } from "./claudeStrategy.ts";
import { localStrategy } from "./localStrategy.ts";
import { codeOf } from "./local/code.ts";
import { stillThere } from "./local/stillThere.ts";
import { renamesOf } from "./local/units.ts";
import { earlierId } from "./reviewPrompt.ts";
import { ReviewFailed } from "./ReviewFailed.ts";
import * as Reviews from "./Reviews.ts";
import * as ReviewMemory from "./ReviewMemory.ts";
import * as ReviewLinks from "./links/ReviewLinks.ts";
import * as GitHubWait from "./links/githubWait.ts";
import { leaveOut, withLeftOut } from "./links/leaveOut.ts";
import { linkedReachOf, ownReachOf } from "./links/linkedReach.ts";
import { markLinked } from "./links/markLinked.ts";
import { LinkedUnshown } from "./links/LinkedUnshown.ts";
import type { LinkedCode, ReviewedCode } from "./ReviewStrategy.ts";
import * as ReviewPause from "./ReviewPause.ts";
import * as ReviewStore from "./ReviewStore.ts";
import * as ReviewStatus from "./ReviewStatus.ts";

// Runs a review: fetches the pull request's head and base commits into a bare repository on this
// machine, gives a review strategy (ReviewStrategy.ts; a Claude turn, claudeStrategy.ts) the diff,
// the repository's brief and the rule files covering the change, both from the base
// (reviewBrief.ts, ruleFiles.ts), the issues it names (issues/pullIssues.ts), the findings earlier
// reviews left open and the head commit's code, and keeps what it hands in, with every open finding
// it didn't say no longer holds and the owner didn't dismiss, so its summary and status agree with
// the findings left on the pull request's lines. A pull request that merged is reviewed too, at the
// head and base it merged with, when Review is pressed on it or the once-a-minute pass owes it one.
// The agent gets no checkout, no shell and none of runnerbox's other tools. A finished review is posted
// on the pull request as one comment, on a repository the owner turned that on for, as the App or
// under the owner's sign-in as PostingCredential.ts decides; the agent never writes to GitHub
// itself. Everything is read under the owner's sign-in. One review runs at a time; the rest wait
// their turn. A review the Claude account couldn't run isn't one: it's dropped, and reviews that
// start on their own wait for the account (accountPause.ts).

const GITHUB_GIT = "https://github.com";
// More changed lines than the owner's limit is too much to review well in one pass, and the review
// says so instead. Lockfiles and generated files don't count. The diff's size is bounded too: 100
// characters a line under the limit, and never past 300,000, the most reviews were run with
// beside the files the reviewer reads, so raising the limit lets in more short lines, never a
// longer diff than one turn was shown to hold.
const DIFF_CHARS_PER_LINE = 100;
const MAX_DIFF_CHARS = 300_000;
const REVIEW_LIMIT = "20 minutes";
// A local model reads the change in parts and stops politely at its limit, keeping what it
// proved; the review is cut off only if it runs this much past that.
const LOCAL_LIMIT_MS = 45 * 60_000;
const LOCAL_OVERRUN_MINUTES = 5;
const REPLACED = "Replaced by a newer push.";
// The turn's MCP token is revoked when the review ends. This only bounds one a crash left behind.
const TOKEN_TTL_MS = 30 * 60_000;
// How long fetching all of a review's linked repositories may take together, so slow ones never take
// the review's own time.
const LINKED_FETCH_MS = 2 * 60_000;
const EXCERPT_LINES = 40;
// GitHub's clock and this machine's may differ by this much, so a summary whose answer was lost is
// looked for among comments made from this long before its request was sent to this long after the
// request's own timeout.
const CLOCK_SLACK_MS = 60_000;
// A summary whose answer was lost is looked for at the next review within a week of its request,
// through at most this many pages of 100 comments. Past either it's given up for good and a new
// summary is made, leaving the lost one, if it was made, as a second.
const LOOK_FOR_LOST_MS = 7 * 24 * 60 * 60_000;
const LOST_PAGES = 5;
// How long a merged pull request's comment waits for a bot pass before it stops waiting.
const MERGED_WAIT_MS = 7 * 24 * 60 * 60_000;
const PAGE_SIZE = 100;

// An automatic review that came up while reviews wait for the account, and wasn't its try.
class NotTried extends Schema.TaggedError<NotTried>()("NotTried", {}) {}
// A press of Review this soon after a try failed on the account is told so rather than tried again.
const PRESSED_AGAIN_MS = 60_000;
const DAY_MS = 24 * 3_600_000;
export type ToolRefused = { readonly message: string };
// What an answer's turn came to: what it last wrote; `paused` when reviews wait for the account, or
// the account turned it away, which pauses them; `unrun` when it can't run now otherwise, both to
// try again; `skipped` when `prepare` stopped it once it had its place in the queue; or failed.
export type AnswerTurn = { readonly kind: "said"; readonly text: string } | { readonly kind: "paused" | "unrun" | "skipped" | "failed" };
// What an answer's turn is given, read once it has its place in the queue.
export type AnswerInput = { readonly headSha: string; readonly systemPrompt: string; readonly prompt: string };
const ANSWER_TURN_MS = 4 * 60_000;

// What a review's turn may read, and what it handed in.
type Reading = ClaudeReading & ReviewedCode;
// `checked` holds the token a status check was set with, so however the review ends its check is
// settled and never left pending on the commit. `auto` when the pass started it, and `account` the
// review account it runs on, as accountKey names it. `quiet` for one run while reviews wait for the
// account, a try, which sets no status: the pass gives the head its word once it ends. `asked` once
// a turn of it has ended, which only then says whether the account works.
// `local` for one on a local model, which posts nothing and sets no status.
// `replaced` once a push replaced it.
// `posts` unless it's a local model's whose posting the owner hasn't turned on: then it posts
// nothing and sets no status.
// `issuesRead` once this run read the pull request's issues, so only it posts their words.
type Run = { review: Review; stopped: boolean; replaced?: boolean; fiber?: Fiber.Fiber<void, unknown>; checked: string | null; auto: boolean; account: string; quiet: boolean; asked: boolean; local: boolean; posts: boolean; issuesRead?: true };

type StartOptions = {
  readonly merged?: boolean;
  readonly auto?: boolean;
  readonly charge?: (review: Review) => Effect.Effect<void, ReviewError>;
  readonly rerunOf?: { readonly headSha: string; readonly base: string };
};

export class ReviewRuns extends Context.Service<
  ReviewRuns,
  {
    readonly read: (repo: string, number: number, canReview: boolean) => Effect.Effect<PullReviews, ReviewError>;
    // What the pull request changed as of a commit one of its kept reviews read, from GitHub.
    readonly diff: (repo: string, number: number, headSha: string) => Effect.Effect<ReviewDiff, ReviewError>;
    // Checks the pull request can be reviewed, records the review and returns it; the work goes on
    // in the background and ends in the store. `merged` lets a pull request that merged be
    // reviewed too: pressing Review asks for it, and the pass for one it owes (owedReviews.ts). One
    // closed without merging never is. `auto` when the pass starts it, which then waits while the
    // account is paused; pressing Review tries at once. `charge` counts it toward the day's limit,
    // before it's recorded, and a review it refuses doesn't start. `rerunOf` is the head and base a
    // rerun was granted for, and a pull request GitHub gives on another isn't started.
    readonly start: (repo: string, number: number, options?: StartOptions) => Effect.Effect<Review, ReviewError>;
    // Returns once the review has ended and that's kept.
    readonly stop: (repo: string, number: number) => Effect.Effect<Review, ReviewError>;
    // Whether a review of the pull request is queued or running here. Until it ends, its status is its own to set.
    readonly running: (repo: string, number: number) => Effect.Effect<boolean>;
    // Whether any review is queued or running here, so the pass starts an owed one only into an empty queue.
    readonly busy: Effect.Effect<boolean>;
    // Why reviews wait for the Claude account, and whether a try is due, or null when they don't. A
    // pause ends once a review finishes or its turn fails for a reason of its own, or the review
    // account changes. While Claude Code reads as signed out it's one for a sign-in, tried once it's back.
    readonly paused: Effect.Effect<{ readonly problem: PauseProblem; readonly due: boolean; readonly held: AccountPause } | null>;
    // The account reviews run on, null once it's gone, and every account that can review.
    // `localPosting` while it's a local model: whether its reviews are posted to GitHub.
    readonly account: Effect.Effect<{ readonly chosen: ReviewAccount | null; readonly choices: ReadonlyArray<ReviewAccount>; readonly localPosting?: boolean }, ReviewError>;
    // Turns posting to GitHub on or off for reviews on the chosen account, which must be a local model's.
    readonly setLocalPosting: (post: boolean) => Effect.Effect<void, ReviewError>;
    // Makes `accountId` the account reviews run on, when its provider can review.
    readonly chooseAccount: (accountId: string) => Effect.Effect<void, ReviewError>;
    // Counts up each time the account reviews run on is chosen.
    readonly accountChanged: Stream.Stream<number>;
    // Runs a write of the review model, so no review takes the account and model between choices.
    readonly choosing: <A, E>(write: Effect.Effect<A, E>) => Effect.Effect<A, E>;
    // When each review that wasn't one started, in the last day, so the day's limit doesn't count it.
    readonly uncounted: Effect.Effect<ReadonlySet<string>>;
    // Counts up each time a start turns out not to be a review, so the day's count is put right at once.
    readonly uncountedChanged: Stream.Stream<number>;
    // Posts the pull request's newest review when its comment waits for a bot pass and one can be
    // had now, or for GitHub to answer about a linked repository, or says posting is off when the
    // owner turned it off since, and returns it as kept then. Null otherwise.
    readonly repost: (repo: string, number: number) => Effect.Effect<Review | null>;
    // The agent's tools, for the review its turn's token is bound to.
    // Each reads the pull request's head commit, or with `repository`, a repository linked to it.
    readonly readFile: (sessionId: string, path: string, from: number | undefined, to: number | undefined, repository?: string) => Effect.Effect<FileLines, ToolRefused>;
    readonly search: (sessionId: string, pattern: string, options: { readonly glob?: string | undefined; readonly ignoreCase?: boolean | undefined }, repository?: string) => Effect.Effect<Matches, ToolRefused>;
    readonly listFiles: (sessionId: string, glob: string | undefined, repository?: string) => Effect.Effect<Listed, ToolRefused>;
    // The repositories linked to the one under review that this review may read, each with its commit and what it is.
    readonly linkedOf: (sessionId: string) => Effect.Effect<ReadonlyArray<{ readonly repository: string; readonly commit: string; readonly about: string }>, ToolRefused>;
    // The commit a review's own turn reads, for what else it may read through it, such as the
    // packages that commit's lockfiles pin.
    readonly reviewed: (sessionId: string) => Effect.Effect<{ readonly dir: string; readonly commit: string; readonly repo: string }, ToolRefused>;
    readonly submit: (sessionId: string, review: SubmittedReview) => Effect.Effect<void, ToolRefused>;
    // One turn answering a reply to a finding, as ReviewAnswers.ts asks it.
    readonly answerTurn: (repo: string, prepare: Effect.Effect<AnswerInput | null>) => Effect.Effect<AnswerTurn>;
  }
>()("runnerbox/server/reviews/ReviewRuns") {}

// Past this a diff takes a client longer to draw than anyone would read.
const MAX_SENT_DIFF_CHARS = 1_000_000;

// A pull request whose kept reviews' diffs and waiting comments are still served: one closed
// without merging isn't, as before merged ones could be reviewed.
const openOrMerged = (pull: PullToReview | null) => (pull === null || pull.state === "closed" ? null : pull);

const nowIso = Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms).toISOString()));

const make = Effect.gen(function* () {
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const fs = yield* FileSystem.FileSystem;
  const config = yield* QueueConfig;
  const github = yield* GitHub.GitHub;
  const reach = github.reach.pipe(Effect.mapError(Reviews.withoutGitHub));
  const reviews = yield* Reviews.Reviews;
  const store = yield* ReviewStore.ReviewStore;
  const summaries = yield* PullSummaries.PullSummaries;
  const replies = yield* ReviewReplies.ReviewReplies;
  const statuses = yield* ReviewStatus.ReviewStatus;
  const credential = yield* PostingCredential;
  const memory = yield* ReviewMemory.ReviewMemory;
  const links = yield* ReviewLinks.ReviewLinks;
  const pauses = yield* ReviewPause.ReviewPause;
  const accounts = yield* AccountStore.AccountStore;
  const auth = yield* AuthStore.AuthStore;
  const endpoint = yield* LocalEndpoint.LocalEndpoint;
  const drivers = yield* Drivers;
  const claude = drivers.get("claude");
  const scope = yield* Effect.scope;
  const { descriptor } = yield* EnvironmentIdentity.EnvironmentIdentity;
  const gitBase = config.gitBase ?? GITHUB_GIT;
  // Who GitHub says wrote a comment made with a bot pass. No user can take a login with brackets.
  const appLogin = config.app === undefined ? null : `${config.app.slug}[bot]`;
  // Every summary the App posts ends with this, which GitHub doesn't show: this machine, as a hash of
  // its environment ID so the ID itself isn't published, and the review that posted it. One whose
  // answer was lost is told from another machine's, or another review's, by it.
  const machine = createHash("sha256").update(descriptor.environmentId).digest("hex").slice(0, 16);
  const markerOf = (reviewId: string) => `<!-- runnerbox-summary machine=${machine} review=${reviewId} -->`;
  const keyOf = (repo: string, number: number) => `${repo}#${number}`;

  const runs = new Map<string, Run>();
  const notReviews = new Set<string>();
  const dropped = yield* SubscriptionRef.make(0);
  const readings = new Map<string, Reading>();
  // How every review runs: a Claude turn with runnerbox's review tools over the head commit, which
  // reach its code through `readings` for as long as it runs.
  const openTools = (code: ReviewedCode) =>
    Effect.gen(function* () {
      const grant = yield* Effect.acquireRelease(auth.mintMcpToken("review", { ttlMs: TOKEN_TTL_MS }), ({ session }) => auth.revoke(session.id).pipe(Effect.ignore));
      const reading: Reading = { ...code, opened: new Set(), submitted: null };
      yield* Effect.acquireRelease(
        Effect.sync(() => readings.set(grant.session.id, reading)),
        () => Effect.sync(() => readings.delete(grant.session.id)),
      );
      return { mcp: { url: `${yield* endpoint.baseUrl}/mcp`, token: grant.token }, reading };
    });
  const strategy = claudeStrategy({ runTurn: claude.runTurn, open: openTools });
  const lock = yield* Semaphore.make(1);
  const oneAtATime = yield* Semaphore.make(1);

  // A change the store refuses, as one that wouldn't read back, leaves the last good record in
  // memory, so saving the review as failed afterwards isn't refused too.
  const keep = (run: Run, change: Partial<Review>) =>
    Effect.suspend(() => {
      const before = run.review;
      run.review = { ...run.review, ...change };
      return store.put(run.review).pipe(Effect.tapError(() => Effect.sync(() => void (run.review = before))));
    });

  const unreadableAccounts = () => new ReviewError({ reason: "unreadable" });
  const choiceFile = yield* makeAccountFile(fs, serverDir);
  // The account reviews ran on before the owner could pick one: the default when it's a Claude
  // account, else runnerbox's own login. Written out as the choice when there's no choice file, so
  // nobody's reviews change until the owner picks one. A default that's gone ran none: then reviews
  // need a choice, until the owner makes one.
  const ranOn = accounts.resolve(undefined).pipe(
    Effect.map((preferred): string | null => (preferred.driver === "claude" ? preferred.id : BUILT_IN_ACCOUNT_ID)),
    Effect.catch((error) => (error.reason === "not_found" ? Effect.succeed(null) : Effect.fail(unreadableAccounts()))),
  );
  // Settled as the server starts, before any account change is taken, so changing the threads'
  // default early on can't move reviews. One that can't be read yet is settled when it's asked for.
  yield* choiceFile.choice(ranOn).pipe(Effect.ignore);
  // Held while the choice of account or model is written, and while a review takes both, so a
  // review never runs on one choice's account with another's model.
  const choiceLock = yield* Semaphore.make(1);
  // What a review starts on, taken in one place: the chosen account and the model, or why reviews
  // wait for a choice instead. Nothing else is ever run on.
  const chosen = choiceLock.withPermits(1)(
    Effect.gen(function* () {
      const state = yield* choiceFile.choice(ranOn);
      const { model } = yield* reviews.settings;
      if (state._tag === "NeedsChoice") return { _tag: "Paused" as const, problem: ACCOUNT_UNCHOSEN };
      if (state._tag === "Unreadable") return { _tag: "Paused" as const, problem: CHOICE_UNREADABLE };
      const account = yield* accounts.resolve(state.accountId).pipe(
        Effect.map((found) => (canReview(found.driver) ? found : null)),
        Effect.catch((error) => (error.reason === "not_found" ? Effect.succeed(null) : Effect.fail(unreadableAccounts()))),
      );
      // A local model's reviews post only once the owner turned that on for it, as it runs now, on the
      // same model server and model; Claude's always may.
      const posts = account === null ? false : account.local === undefined || (state.posting !== null && state.posting.url === account.local.url && state.posting.model === account.local.model);
      return account === null ? { _tag: "Paused" as const, problem: ACCOUNT_GONE } : { _tag: "Ready" as const, account, model, posts };
    }),
  );
  type Ready = Extract<Effect.Success<typeof chosen>, { readonly _tag: "Ready" }>["account"];
  // Names a review account by what it runs as, so a pause holds only while it's the same one.
  const accountKey = (account: Ready) => createHash("sha256").update(JSON.stringify([account.id, account.home, account.apiKey])).digest("hex");
  // Whether a local model's review may post now: the owner's switch is on for its account, as it ran.
  const postsNow = (review: Review) =>
    chosen.pipe(
      Effect.map((now) => now._tag === "Ready" && now.posts && now.account.id === review.account?.id && now.account.local?.model === review.local?.model),
      Effect.orElseSucceed(() => false),
    );
  // What a local review keeps of the model that ran it: its name, and the address of its machine.
  const ranOnLocal = (server: { readonly model: string; readonly url: string }) => ({ model: server.model, at: URL.canParse(server.url) ? new URL(server.url).host : server.url });
  // Whether an account can run a review on this machine now.
  const readyOn = (account: Ready) => drivers.get(account.driver).status({ hasKey: account.apiKey !== null, home: account.home, ...(account.local === undefined ? {} : { local: { server: account.local, apiKey: account.apiKey } }) });

  const gitFailure = <A>(result: GitResult<A>): Effect.Effect<A, ReviewFailed> => (result.ok ? Effect.succeed(result.value) : Effect.fail(new ReviewFailed({ why: result.why })));

  const decodeComment = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.Int, html_url: Schema.String }));
  const decodeComments = Schema.decodeUnknownOption(
    Schema.Array(Schema.Struct({ id: Schema.Int, html_url: Schema.String, created_at: Schema.String, body: Schema.optionalKey(Schema.NullOr(Schema.String)), user: Schema.NullOr(Schema.Struct({ login: Schema.String, type: Schema.String })) })),
  );
  const COULD_NOT_POST = "This review couldn't be posted on the pull request. The next one tries again.";
  // The status check a review sets on the commit it reviews, which a branch rule can require: only
  // on a repository that posts, with the owner's switch for it on.
  const STATUS_REFUSED = "GitHub didn't take the status check. The GitHub App needs Commit statuses: Read and write.";
  // A local model's review posts nothing and sets no status.
  // What a run's review says on a status already set on its head. One whose turn came on a local
  // model the owner hasn't turned posting on for settles it in neutral words, never as its own.
  const wordOf = (run: Run, review: Review) => (run.posts ? settledStatus(review) : LOCAL_SETS_NONE);
  const statusOn = (settings: Effect.Success<typeof reviews.settings>, repo: string, run: Run) => run.posts && settings.post.includes(repo) && settings.rules.status;
  // A review sets the status in the context of the base it reviewed into, whatever the pull request is into by then.
  const headOf = (run: Run) => ({ repo: run.review.repo, number: run.review.number, sha: run.review.headSha, base: run.review.base, merged: run.review.merged === true });
  // Sets it with `token`, which the run keeps once GitHub took it, so however the review ends its
  // check is settled. A refusal is said on the review, and the pass sets the status once it ends.
  const setStatus = (run: Run, token: string, status: CommitStatus) =>
    Effect.gen(function* () {
      if (yield* statuses.set(headOf(run), token, status)) run.checked = token;
      else yield* keep(run, { statusProblem: STATUS_REFUSED });
    });

  const COULD_NOT_POST_INLINE = "This review's comments on the changed lines couldn't be posted. The next review tries again.";
  const WAITS_FOR_RELAY = "Not posted yet: the summary on this pull request is the App's, and the linked relay gave no bot pass. It's posted as the App once one comes, or under the owner's name if the relay's GitHub access is turned off.";
  // The one refusal of the link rule that's asked again: GitHub not answering. The comment waits, and
  // `repost` tries again on each pass, asking the rule again.
  const WAITS_FOR_GITHUB = "Not posted yet: GitHub didn't answer about a linked repository. It's tried again later.";
  // How #470 worded it, which reviews kept waiting since then still say.
  const waitsForGitHub = (problem: string | undefined) => problem === WAITS_FOR_GITHUB || problem === "Not posted yet: GitHub didn't answer about a linked repository. It's tried again on the next pass.";
  // The tries of each pull request's waiting comment (githubWait.ts), in memory, so a restart tries
  // again at once. Dropped once its wait ends.
  const githubTries = new Map<string, GitHubWait.Tried>();
  const NEWER_RECORD = "Not posted: this machine's record of the pull request's summary was written by a newer RunnerBox, so this one can't tell which comment is the summary and posts no comments. Update RunnerBox.";
  const POSTING_OFF = "Not posted: posting on GitHub was turned off for this repository while this review waited for a bot pass.";
  const LOCAL_POSTING_OFF = "Not posted: posting on GitHub was turned off for this local model's reviews while this review waited for a bot pass.";
  // A merged pull request's waiting comment has no pass of its own to end it, as an open one's does
  // when it closes, so it stops waiting once GitHub no longer has the pull request, or after a week.
  const PULL_GONE = "Not posted: GitHub no longer has this pull request, or the App can no longer see it.";
  const WAITED_A_WEEK = "Not posted: no bot pass came, or GitHub didn't take the comment, within 7 days of this review.";
  const oldRemains = (holder: "bot" | "owner") => `The earlier summary, ${holder === "bot" ? "posted as the App" : "under the owner's name"}, couldn't be deleted, so it's still on the pull request.`;

  // GitHub said it made no comment: a refusal or a 4xx. A 5xx, no answer or an answer that can't
  // be read may still have made one.
  const madeNone = (reply: GitHubReply) => reply.kind === "refused" || (reply.kind === "error" && reply.status !== null && reply.status < 500);

  // The summary a lost request made, if it made one: a comment that GitHub says the App's bot user
  // wrote, made while that request could have been done, and that carries this machine's and that
  // review's marker. All three, since every machine on the App, and anyone with push access who asks
  // the relay for a pass, writes as the same bot user, and anyone can write a marker. Of several,
  // the oldest: the request's own comment exists before anyone can have copied its marker.
  // GitHub's `since` goes by when a comment last changed, so the window is checked here against when
  // each was made. Its list is in the order comments were made, so the pages stop at the first
  // comment made after the window. Fails when GitHub can't be asked.
  const lostSummary = (repo: string, number: number, ownerToken: string, making: NonNullable<PullSummaries.Summary["making"]>, held: PullSummaries.SummaryHolder | null) =>
    Effect.gen(function* () {
      const sent = Date.parse(making.since);
      if (appLogin === null || !((yield* Clock.currentTimeMillis) - sent <= LOOK_FOR_LOST_MS)) return null;
      const [from, to] = [sent - CLOCK_SLACK_MS, sent + GITHUB_REQUEST_TIMEOUT_MS + CLOCK_SLACK_MS];
      const marker = markerOf(making.review);
      const made: Array<{ readonly id: number; readonly html_url: string }> = [];
      for (let page = 1; page <= LOST_PAGES; page += 1) {
        const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${repo}/issues/${number}/comments?since=${new Date(from).toISOString()}&per_page=${PAGE_SIZE}&page=${page}`, ownerToken));
        const listed = reply.kind === "ok" ? decodeComments(reply.body) : Option.none();
        if (Option.isNone(listed)) return yield* new ReviewFailed({ why: "Couldn't look for a summary GitHub may have made." });
        for (const each of listed.value) {
          const at = Date.parse(each.created_at);
          if (each.user?.login === appLogin && each.user.type === "Bot" && at >= from && at <= to && (each.body ?? "").includes(marker) && each.id !== held?.id) made.push(each);
        }
        if (listed.value.length < PAGE_SIZE || listed.value.some((each) => Date.parse(each.created_at) > to)) break;
      }
      const oldest = made.toSorted((a, b) => a.id - b.id)[0];
      return oldest === undefined ? null : ({ by: "bot", id: oldest.id, url: oldest.html_url } satisfies PullSummaries.SummaryHolder);
    });

  // The pull request's summary record. Without one, as before it was kept or when it can't be read,
  // it's taken from the kept reviews: the newest one's comment, and the findings they left on lines.
  // A summary the App was making when its answer was lost is found first, and when that was a move
  // from the owner's, the owner's is deleted once, as the move would have. `newer` when a newer
  // server wrote the record, which this one can't read.
  const summaryOf = (repo: string, number: number, ownerToken: string) =>
    Effect.gen(function* () {
      const read = yield* summaries.get(repo, number);
      if (read.kind === "newer") return "newer" as const;
      const known = read.kind === "summary" ? read.summary : null;
      if (known === null) {
        const kept = yield* store.list(repo, number);
        const last = kept.find((each) => each.comment !== undefined);
        const holder = last?.comment === undefined ? null : { by: last.postedAs ?? "owner", id: last.comment.id, url: last.comment.url };
        return { holder, making: null, inline: kept.toReversed().flatMap((each) => each.postedInline ?? []) } satisfies PullSummaries.Summary;
      }
      if (known.making === null) return known;
      const old = known.holder;
      const lost = yield* lostSummary(repo, number, ownerToken, known.making, old);
      if (lost !== null && old?.by === "owner") yield* Effect.promise(() => githubRequest(config.apiBase, "DELETE", `repos/${repo}/issues/comments/${old.id}`, ownerToken));
      const found = { ...known, holder: lost ?? old, making: null } satisfies PullSummaries.Summary;
      yield* summaries.set(repo, number, found);
      return found;
    });

  // Leaves each finding on the lines it points at, as one GitHub review, when the diff shows them.
  // A finding in `earlier`, the ones already left on this pull request's lines, isn't left again,
  // nor one carried from an earlier review, whose lines are that review's commit's, not this one's.
  // `findings` are those that may be posted (leaveOut.ts).
  // With `suggest`, a fix for exactly those lines goes with it, for a person to commit. `unshown` is
  // asked right before the write, as before every one that carries the reviewer's words, suggestions
  // included.
  const postInline = Effect.fn("ReviewRuns.postInline")(function* (run: Run, findings: ReadonlyArray<ReviewFinding>, poster: Poster, lines: ReturnType<typeof commentableLines>, earlier: ReadonlySet<string>, suggest: boolean, unshown: Effect.Effect<string | null>) {
    const { repo, number, headSha } = run.review;
    const placed = yield* Effect.try(() =>
      findings.flatMap((finding) => {
        const key = findingKey(finding);
        const anchor = earlier.has(key) || finding.commit !== undefined ? null : anchorOf(finding, lines.get(finding.path));
        if (anchor === null) return [];
        const where = "start_line" in anchor ? { ...anchor, start_side: "RIGHT" } : anchor;
        return [{ key, comment: { path: finding.path, side: "RIGHT", ...where, body: findingComment(finding, suggest ? suggestedFix(finding, anchor) : null) } }];
      }),
    );
    if (placed.length === 0) return {};
    const count = placed.length === 1 ? "1 finding" : `${placed.length} findings`;
    const body = { commit_id: headSha, event: "COMMENT", body: `${count} on the changed lines. <sub>Posted by RunnerBox.</sub>`, comments: placed.map(({ comment }) => comment) };
    const why = yield* unshown;
    if (why === ReviewLinks.SKIPPED.unanswered) return { commentWaits: true, commentProblem: WAITS_FOR_GITHUB } as const;
    if (why !== null) return { commentProblem: `Not posted on the changed lines: what it read in a linked repository may not be shown here now. ${why}` };
    const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "POST", `repos/${repo}/pulls/${number}/reviews`, poster.token, body));
    if (poster.by === "bot" && refusesToken(reply)) yield* credential.refused(repo, poster);
    // Which comment holds which finding, so a reply to one can be told apart (ReviewReplies.ts).
    if (reply.kind === "ok") yield* replies.left(repo, number, reply.body, placed.map(({ key, comment }) => ({ key, body: comment.body })));
    return reply.kind === "ok" ? { postedInline: placed.map(({ key }) => key) } : { commentProblem: COULD_NOT_POST_INLINE };
  });

  // Leaves the finished review on its pull request as one comment: the comment the pull request's
  // last posted review left is rewritten, so a pull request holds one, and a new one is made when
  // there's none or it was deleted. A review that can't be posted is still done, and says why.
  // Who posts it is PostingCredential's choice, with one rule on top: the relay or GitHub failing on
  // its own never moves a pull request's summary back from the App to the owner, so a flaky relay
  // can't flap it, since each move is a new comment that notifies everyone watching. Only the owner's
  // setting moves it back: unlinking, or turning the relay's GitHub access off. A move makes the new
  // comment first, then deletes the old one with the owner's sign-in, once; one that can't be deleted
  // stays, and the review says so. When the App holds the summary and has no pass, nothing is posted
  // under the owner's name: the review waits for the relay (`commentWaits`) and `repost` posts it once
  // a pass comes, or the owner's setting changes. A pass GitHub refuses is dropped, and the owner
  // posts instead unless the App holds the summary. Who holds the summary, and its comment, is the
  // pull request's own record (PullSummaries.ts), never read back from its pruned list of reviews.
  const postComments = Effect.fn("ReviewRuns.postComments")(function* (run: Run, ownerToken: string, lines: ReturnType<typeof commentableLines>, rules: ReviewRules) {
    const { repo, number } = run.review;
    // A finding that rests on a linked repository that isn't public, and may not reach this pull
    // request's readers now, is left out (leaveOut.ts). Nothing is posted while what the review itself
    // read or was shown may not. Every comment, the summary and the lines', a retry and a delayed post
    // through `repost`, comes through here, and asks again right before each write.
    // Issue words are posted only by the run that read them just now. A repost, or a comment that
    // waited, is posted without them: the issue may have changed, moved or gone since.
    const posting = run.issuesRead ? run.review : withoutIssues(run.review);
    const own = ownReachOf(run.review);
    const marks = linkedReachOf(run.review).filter((each) => !own.some((mine) => mine.id === each.id));
    const refused = yield* links.refusedOf(repo, marks);
    // GitHub not answering leaves nothing out: the whole comment waits, and is asked again (`repost`).
    if ([...refused.values()].includes(ReviewLinks.SKIPPED.unanswered)) return yield* new LinkedUnshown({ why: ReviewLinks.SKIPPED.unanswered });
    const shown = leaveOut(posting, new Set(refused.keys()));
    const unshown = links.allowedNow(repo, linkedReachOf(shown.review));
    const stillShown = unshown.pipe(Effect.flatMap((why) => (why === null ? Effect.void : Effect.fail(new LinkedUnshown({ why })))));
    // Building the comment is the one step here that runs over the reviewer's own words, so
    // anything it throws is a comment that couldn't be posted, not a review that failed.
    const text = yield* Effect.try(() => withLeftOut(reviewComment(shown.review), shown.left));
    const bodyOf = (poster: Poster) => ({ body: poster.by === "bot" ? `${text}\n\n${markerOf(run.review.id)}` : text });
    const found = yield* summaryOf(repo, number, ownerToken);
    // The App may hold a summary this server can't see, so nothing is posted over or beside it.
    if (found === "newer") return { commentProblem: NEWER_RECORD } satisfies Partial<Review>;
    let record = found;
    const save = (change: Partial<PullSummaries.Summary>) =>
      Effect.suspend(() => {
        record = { ...record, ...change };
        return summaries.set(repo, number, record);
      });
    const earlier = record.holder;
    const holder = earlier?.by ?? null;
    const waits = (poster: Poster): Partial<Review> => ({ commentWaits: true, commentProblem: WAITS_FOR_RELAY, ...(poster.fallback === null ? {} : { botProblem: poster.fallback }) });
    // A summary the App is to make is recorded as being made first, and that's cleared only once
    // GitHub says it made none; what it made is recorded below.
    const create = (poster: Poster) =>
      Effect.gen(function* () {
        yield* stillShown;
        if (poster.by === "bot") yield* save({ making: { since: yield* nowIso, review: run.review.id } });
        const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "POST", `repos/${repo}/issues/${number}/comments`, poster.token, bodyOf(poster)));
        if (poster.by === "bot" && madeNone(reply)) yield* save({ making: null });
        return reply;
      });
    // Rewrites `earlier` with the poster's token, or makes a new comment when there's none.
    const place = (poster: Poster) =>
      Effect.gen(function* () {
        const token = poster.token;
        if (earlier !== null) yield* stillShown;
        const rewritten = earlier === null ? null : yield* Effect.promise(() => githubRequest(config.apiBase, "PATCH", `repos/${repo}/issues/comments/${earlier.id}`, token, bodyOf(poster)));
        // A comment that's gone, or that this sign-in may not rewrite, such as one left by whoever was
        // signed in before, is replaced by a new one. GitHub not answering, or not taking the token, is
        // told, not answered with a second comment.
        // GitHub also answers 403 when it's asked too often, which a second comment wouldn't help, so
        // a 403 counts as "may not rewrite" only when the comment can still be read.
        const readable = rewritten !== null && rewritten.kind === "error" && rewritten.status === 403 && earlier !== null ? (yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${repo}/issues/comments/${earlier.id}`, ownerToken))).kind === "ok" : false;
        const replace = rewritten !== null && (rewritten.kind === "refused" ? rewritten.status === 404 : rewritten.kind === "error" && (readable || rewritten.status === 410 || rewritten.status === 422));
        return rewritten === null || replace ? yield* create(poster) : rewritten;
      });

    let poster = yield* credential.of(repo, ownerToken);
    if (holder === "bot" && poster.by === "owner" && !poster.chosen) return waits(poster);
    let reply = holder !== null && holder !== poster.by ? yield* create(poster) : yield* place(poster);
    if (poster.by === "bot" && refusesToken(reply)) {
      yield* credential.refused(repo, poster);
      poster = yield* credential.of(repo, ownerToken);
      if (holder === "bot") return waits(poster);
      reply = yield* place(poster);
    }
    const posted = reply.kind === "ok" ? decodeComment(reply.body) : Option.none();
    if (Option.isNone(posted)) return { commentProblem: COULD_NOT_POST };
    yield* save({ holder: { by: poster.by, id: posted.value.id, url: posted.value.html_url }, making: null });
    // A move: the old summary goes once its successor is recorded, with the owner's sign-in, once.
    let note: string | null = null;
    if (earlier !== null && earlier.by !== poster.by && earlier.id !== posted.value.id) {
      const removed = yield* Effect.promise(() => githubRequest(config.apiBase, "DELETE", `repos/${repo}/issues/comments/${earlier.id}`, ownerToken));
      if (removed.kind !== "ok" && !(removed.kind === "refused" && removed.status === 404)) note = oldRemains(earlier.by);
    }
    // Only after the summary, which the lines' comments read as part of.
    const inline: Partial<Review> = rules.inline ? yield* postInline(run, shown.postable, poster, lines, new Set(record.inline), rules.suggestions, unshown).pipe(Effect.orElseSucceed(() => ({ commentProblem: COULD_NOT_POST_INLINE }))) : {};
    // Kept on the record as well as the review, which is pruned. A record that can't be written
    // costs a repeat of these findings, not the posted review.
    const left = inline.postedInline;
    if (left !== undefined) yield* save({ inline: [...record.inline, ...left] }).pipe(Effect.ignore);
    const problems = [note, inline.commentProblem ?? null].filter((each) => each !== null);
    return {
      comment: { id: posted.value.id, url: posted.value.html_url },
      ...(inline.postedInline === undefined ? {} : { postedInline: inline.postedInline }),
      ...(inline.commentWaits === true ? { commentWaits: true } : {}),
      ...(problems.length === 0 ? {} : { commentProblem: problems.join(" ") }),
      postedAs: poster.by,
      ...(poster.fallback === null ? {} : { botProblem: poster.fallback }),
    } satisfies Partial<Review>;
  }, Effect.catchTag("LinkedUnshown", ({ why }) => Effect.succeed<Partial<Review>>(why === ReviewLinks.SKIPPED.unanswered ? { commentWaits: true, commentProblem: WAITS_FOR_GITHUB } : { commentProblem: `Not posted: what it read in a linked repository may not be shown here now. ${why}` })));

  // The comments, where posting is on, then the status check, which links to the summary. Kept in
  // one write, so whoever reads the review once it says it was posted sees all of it, and who
  // posted it: the App or the owner, and why the owner when it was to be the App.
  const post = Effect.fn("ReviewRuns.post")(function* (run: Run, token: string, lines: ReturnType<typeof commentableLines>) {
    // A local model's posting is read again now, so turning it off while the review ran holds.
    if (run.local) run.posts = yield* postsNow(run.review);
    const settings = yield* reviews.settings;
    const posted: Partial<Review> = run.posts && settings.post.includes(run.review.repo) ? yield* postComments(run, token, lines, settings.rules).pipe(Effect.orElseSucceed(() => ({ commentProblem: COULD_NOT_POST }))) : {};
    const checked = run.checked;
    const status = wordOf(run, { ...run.review, ...posted });
    const took = checked === null || status === null ? true : yield* statuses.set(headOf(run), checked, status);
    yield* keep(run, { ...posted, ...(took ? {} : { statusProblem: STATUS_REFUSED }) });
  });

  // The lines a finding points at, as the owner will see them. A path or range the agent got wrong leaves it without.
  // Generic so whatever else the finding carries, such as the earlier id it names, reaches `openFindings`.
  const excerpt = <Finding extends Omit<ReviewFinding, "code">>(reading: { readonly dir: string; readonly commit: string }, finding: Finding) => {
    const [from, to] = finding.startLine <= finding.endLine ? [finding.startLine, finding.endLine] : [finding.endLine, finding.startLine];
    return Effect.promise((signal) => readLines(reading.dir, reading.commit, finding.path, from, Math.min(to, from + EXCERPT_LINES - 1), signal)).pipe(
      Effect.map((read) => ({ ...finding, startLine: from, endLine: to, code: read.ok ? read.value.lines : [] })),
    );
  };

  // The pull request's open findings before `review`: those of its newest earlier review that
  // finished, which carried every finding still open then, less the ones `rules` dismiss.
  // One found in a review that opened a linked repository that isn't public is shown to the reviewer
  // only while the rule for it holds (ReviewLinks.allowedNow); else it's carried unchecked, and its
  // mark keeps it from being posted.
  const openBefore = (review: Review, rules: ReadonlyArray<MemoryRule>) =>
    store.list(review.repo, review.number).pipe(
      Effect.map((kept) => earlierOpen(kept.find((each) => each.id !== review.id && each.state === "done"), dismissedOn(review.number, rules), MAX_EARLIER)),
      Effect.flatMap((earlier) => {
        const ids = [...new Set(earlier.open.flatMap((finding) => finding.linkedFrom ?? []))];
        if (ids.length === 0) return Effect.succeed(earlier);
        return links.allowedNow(review.repo, ids.map((id) => ({ id }))).pipe(Effect.map((why) => (why === null ? earlier : { ...earlier, shown: earlier.shown.filter((finding) => (finding.linkedFrom ?? []).length === 0) })));
      }),
    );

  const work = (run: Run, pull: PullToReview, account: TurnAccount, rules: ReviewRules) =>
    Effect.gen(function* () {
      yield* keep(run, { state: "running" });
      // Asked for now, not when the review was asked for: a review that waited its turn would find an older token expired.
      const reached = yield* reach;
      if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
      if (!reached.repos.includes(pull.repo)) return yield* new ReviewError({ reason: reached.problem === null ? "unknown_repo" : "github_unreachable" });
      const { token } = reached;
      const posting = yield* reviews.settings;
      if (statusOn(posting, pull.repo, run) && !run.quiet) yield* setStatus(run, token, reviewing(run.review));
      const dir = yield* repoDirectory(join(serverDir, "review-code"), pull.repo);
      // Stopping the review ends git too, so it never outlives the review holding the repository's locks or the token.
      yield* Effect.promise((signal) => fetchCommits(dir, `${gitBase}/${pull.repo}.git`, token, [pull.headSha], signal)).pipe(Effect.flatMap(gitFailure));
      // The base commit too, for the repository's brief, which is read there and never at the head.
      // Without it the review still runs, without the brief, and says so.
      const base = yield* Effect.promise((signal) => fetchCommits(dir, `${gitBase}/${pull.repo}.git`, token, [pull.baseSha], signal));
      const diff = yield* Effect.promise(() => pullDiff(config.apiBase, pull.repo, pull.baseSha, pull.headSha, token));
      // The limit as it is when the review runs, so one changed while a review waited applies to it.
      const { maxChangedLines } = posting.limits;
      if (diff.kind === "too_large") return yield* new ReviewFailed({ why: tooLarge(maxChangedLines) });
      if (diff.kind === "error") return yield* new ReviewFailed({ why: `Couldn't get the diff from GitHub: ${diff.message}.` });
      const shown = reviewableDiff(diff.diff, matchesAny(rules.ignoreFiles));
      if (shown.changedLines > maxChangedLines || shown.diff.length > Math.min(maxChangedLines * DIFF_CHARS_PER_LINE, MAX_DIFF_CHARS)) return yield* new ReviewFailed({ why: tooLarge(maxChangedLines) });
      // The brief, for the files the reviewer is shown changing, so a file of it for some paths only
      // applies when the change touches them.
      const brief = base.ok ? yield* Effect.promise((signal) => readBrief(dir, pull.baseSha, changedPaths(shown.diff), signal)) : unreadBrief(pull.baseSha, "Couldn't fetch the base commit.");
      if (brief !== null) yield* keep(run, { brief: { commit: brief.commit, files: brief.files.map((file) => file.name), cut: brief.cut, ...(brief.skipped.length > 0 ? { skipped: brief.skipped } : {}) } });
      // Read at the base like the brief, for the files the reviewer is shown changing. Whatever
      // goes wrong reading them, the review goes on without them and says so.
      const ruleFiles = base.ok
        ? yield* Effect.tryPromise((signal) => readRuleFiles(dir, pull.baseSha, changedPaths(shown.diff), signal)).pipe(Effect.orElseSucceed(() => unreadRuleFiles(pull.baseSha, "Couldn't read the rule files at the base commit.")))
        : unreadRuleFiles(pull.baseSha, "Couldn't fetch the base commit.");
      if (ruleFiles !== null) yield* keep(run, { ruleFiles: { commit: ruleFiles.commit, files: ruleFiles.files.map((file) => file.path), cut: ruleFiles.cut } });
      // The issues it closes or is part of, read now, so a later push reads them again. A local model
      // reads the pull request alone. Whatever GitHub says, the review goes on, without them if need be.
      const issuesRead = rules.issues && !run.local ? yield* Effect.promise((signal) => readPullIssues(config.apiBase, pull, token, signal)) : null;
      if (issuesRead !== null && (issuesRead.issues.length > 0 || issuesRead.problem !== null)) yield* keep(run, { issues: { read: issuesRead.issues.map(({ number, relation }) => ({ number, relation })), ...(issuesRead.problem === null ? {} : { problem: issuesRead.problem }) } });
      const issues = issuesRead?.issues ?? [];
      if (issuesRead !== null) run.issuesRead = true;
      const remembered = yield* memory.rulesOf(pull.repo);
      const earlier = yield* openBefore(run.review, remembered);
      // A rule drafted from a marked finding may copy its title, and a review told it isn't marked, so
      // it's never told. It still dismisses that finding on its own pull request.
      const told = remembered.filter((rule) => rule.linkedFrom === undefined);
      // The repositories linked to this one, each checked again now and fetched at its default
      // branch's head. One that can't be read is skipped, with why, which only the app shows. A
      // local model reads the pull request alone.
      // All of them, fetching and removing older commits, share one budget of LINKED_FETCH_MS, so slow
      // ones cost the review that much at most. Each is looked up once more by ID after its fetch, so a name that moved in between isn't
      // read; and only its latest commit is kept, unless it's reviewed itself.
      const fromLinks = run.local ? { available: [], skipped: [] } : yield* links.forReview(pull.repo, reached);
      const linked: LinkedCode[] = [];
      const linkedSkipped = [...fromLinks.skipped];
      const budget = AbortSignal.timeout(LINKED_FETCH_MS);
      for (const each of fromLinks.available) {
        if (budget.aborted) {
          linkedSkipped.push({ repo: each.repo, why: ReviewLinks.SKIPPED.slow });
          continue;
        }
        const linkedDir = yield* repoDirectory(join(serverDir, "review-code"), each.repo).pipe(Effect.orElseSucceed(() => null));
        const fetched = linkedDir === null ? null : yield* Effect.promise((signal) => fetchCommits(linkedDir, `${gitBase}/${each.repo}.git`, token, [each.commit], AbortSignal.any([signal, budget])));
        if (linkedDir === null || !fetched?.ok) {
          linkedSkipped.push({ repo: each.repo, why: budget.aborted ? ReviewLinks.SKIPPED.slow : ReviewLinks.SKIPPED.unfetched });
          continue;
        }
        const still = each.public ? null : yield* links.allowedNow(pull.repo, [{ id: each.id, name: each.repo }]);
        if (still !== null) {
          linkedSkipped.push({ repo: each.repo, why: still });
          continue;
        }
        if (!posting.repos.some((repo) => repo.toLowerCase() === each.repo.toLowerCase())) yield* Effect.promise((signal) => keepOnlyCommit(linkedDir, each.commit, AbortSignal.any([signal, budget])));
        linked.push({ repo: each.repo, dir: linkedDir, commit: each.commit, note: each.note, id: each.id, public: each.public });
      }
      if (linkedSkipped.length > 0) yield* keep(run, { linkedSkipped });
      const code: ReviewedCode = { dir, commit: pull.headSha, repo: pull.repo, linked, linkedOpened: new Set() };
      const material = { pull, diff: shown.diff, brief, ruleFiles, issues, earlier: earlier.shown, rules, remembered: told.map((rule) => rule.text), code, account, limitMs: LOCAL_LIMIT_MS };
      const hooks = { asked: Effect.sync(() => void (run.asked = true)), progress: (read: number, of: number) => keep(run, { progress: { read, of } }).pipe(Effect.ignore) };
      const submitted = yield* (run.local ? localStrategy(material, hooks) : strategy(material, hooks));
      // The prompt already asks for P1s only; a P2 the reviewer reports anyway is still left out.
      const asked = rules.strictness === "high" ? submitted.findings.filter((finding) => finding.priority === "P1") : submitted.findings;
      // A finding is a rule's only when its rule is a whole rule, or a whole sentence of one, from a
      // rule file read at the base, and it keeps the server's text of that rule and file, never the
      // reviewer's. One that quotes anything else, or a file it wasn't given, is kept as an ordinary
      // finding, so a real defect is never lost for the rule it named.
      // `earlier` is named, not spread, so a change here that drops it fails at `openFindings`.
      const grounded = asked.map(({ ruleFile, earlier: was, replacement, shows, issue, ...rest }) => {
        const shown = plainReplacement(replacement);
        const finding = { ...rest, ...(shown === undefined ? {} : { replacement: shown }), ...(shows ? { shows: shows.trim() } : {}) };
        const quoted = finding.rule === null || ruleFile === undefined || ruleFile === null ? null : quotedRule(ruleFiles?.files ?? [], ruleFile, finding.rule);
        // The issue it names is checked with every finding kept, below.
        const onIssue = issue === undefined || issue === null ? {} : { issue };
        return quoted === null ? { ...finding, ...onIssue, earlier: was, rule: null } : { ...finding, ...onIssue, earlier: was, rule: quoted.rule, ruleFile: quoted.path };
      });
      // A local model isn't asked about earlier findings: those whose file or quoted code is gone
      // from the head are closed, and the rest are carried apart, not checked again, outside its count.
      const reader = codeOf({ ...code, changed: [] });
      const renames = renamesOf(diff.diff);
      const still = run.local ? yield* Effect.promise((signal) => Promise.all(earlier.open.map((finding) => stillThere(reader, finding, renames, signal)))) : [];
      const named = run.local ? earlier.open.flatMap((_, index) => (still[index] === false ? [earlierId(index)] : [])) : (submitted.fixed ?? []);
      const { findings: open, fixed, dismissed, unchecked: unshown, dropped } = openFindings(run.local ? { ...earlier, shown: earlier.open } : earlier, yield* Effect.forEach(grounded, (finding) => excerpt(code, finding)), named);
      const before = new Set<ReviewFinding>(earlier.open);
      const carried = run.local ? open.filter((finding) => before.has(finding)) : [];
      const reported = run.local ? open.filter((finding) => !before.has(finding)) : open;
      const unchecked = run.local ? carried.length : unshown;
      // A score held below the reviewer's means its verdict didn't count the findings it carried,
      // so the verdict, which could read "safe to merge" beside "Fix 1 before merging", is left out.
      // A strategy that can't judge the change as a whole gives no score, and so no verdict.
      // Its words may quote a linked repository that isn't public: one it opened, or one an earlier
      // finding it was shown came from. The review records those repositories, and each finding it
      // found or dismissed carries them, so they're posted, or shown to a later reviewer, only while
      // the rule for each holds (ReviewLinks.allowedNow).
      const opened = linked.filter((each) => code.linkedOpened.has(each.repo));
      const quotable = [...new Set([...opened.filter((each) => !each.public).map((each) => each.id), ...earlier.shown.flatMap((finding) => finding.linkedFrom ?? [])])];
      // Every finding it keeps, its own and those carried from earlier reviews, names an issue only
      // while this review read that issue with the quote still in it (issueQuote.ts), in the server's
      // text. Otherwise it's kept as an ordinary finding, as a rule finding is, so an issue can't make
      // a real defect vanish, and nothing is posted from an issue that changed, moved or went.
      const read = (list: ReadonlyArray<ReviewFinding>) => list.map((finding) => withIssueRead(finding, issues));
      const findings = read(markLinked(reported, quotable));
      const dismissedMarked = read(markLinked(dismissed, quotable));
      const score = submitted.score === undefined ? null : scoreWith(submitted.score, findings);
      const verdict = score === null || score < (submitted.score ?? 0) ? null : (submitted.verdict ?? null);
      yield* keep(run, { state: "done", finishedAt: yield* nowIso, costUsd: submitted.costUsd, filesRead: submitted.filesRead, score, impact: submitted.impact ?? null, reach: submitted.reach ?? null, verdict, findings, ...(fixed.length > 0 ? { fixed: read(fixed) } : {}), ...(dismissedMarked.length > 0 ? { dismissed: dismissedMarked } : {}), ...(unchecked > 0 ? { unchecked } : {}), ...(dropped > 0 ? { dropped } : {}), ...(submitted.summary ? { summary: submitted.summary } : {}), ...(submitted.flow && submitted.flow.length > 0 ? { flow: submitted.flow } : {}), ...(submitted.coverage === undefined ? {} : { coverage: submitted.coverage }), ...(carried.length > 0 ? { carried: read(carried) } : {}), ...(opened.length > 0 ? { linked: opened.map(({ repo, commit, id, public: isPublic }) => ({ repo, commit, id, public: isPublic })) } : {}), ...(quotable.length > 0 ? { linkedFrom: quotable } : {}) });
      // After the review is kept as done, so a comment that can't be posted doesn't cost the review.
      // Uninterruptible, so a stop or the time limit can't land between GitHub taking the comment
      // and its ID being kept, which would leave a second comment for the next review to make.
      yield* Effect.uninterruptible(post(run, token, commentableLines(diff.diff)).pipe(Effect.catch(() => keep(run, { commentProblem: COULD_NOT_POST }).pipe(Effect.ignore))));
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: run.local ? Duration.sum(Duration.millis(LOCAL_LIMIT_MS), Duration.minutes(LOCAL_OVERRUN_MINUTES)) : REVIEW_LIMIT,
        orElse: () => Effect.fail(new ReviewFailed({ why: run.local ? "The review ran past its time and was stopped." : "The review took longer than 20 minutes and was stopped." })),
      }),
    );

  // However the work ended, the review says so. A stop by the server leaves it to read as cut short.
  // The run is let go only once its check is settled, so the pass that settles every head (ReviewWatch.ts)
  // never sets one while the review still might.
  // One the account couldn't run, or that waited for it, isn't kept, so the head's earlier review
  // still speaks and the head is reviewed once the account works, and isn't counted.
  const ended = (run: Run, exit: Exit.Exit<void, ReviewFailed | ReviewError | NotTried | { readonly message: string }>) =>
    Effect.gen(function* () {
      const failed = Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause);
      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
      const account = failed && error instanceof ProviderError ? error.account : undefined;
      const unreviewed = account !== undefined || (failed && error instanceof NotTried);
      const now = yield* Clock.currentTimeMillis;
      // A review that finished, or whose turn ran and failed for a reason of its own, shows the
      // account works. One that failed before asking Claude, as too large, shows nothing.
      if (account !== undefined) yield* pauses.failed(account, run.account);
      else if (Exit.isSuccess(exit) || (failed && !unreviewed && run.asked)) yield* pauses.lift();
      if (unreviewed) {
        for (const at of notReviews) if (now - Date.parse(at) > DAY_MS) notReviews.delete(at);
        notReviews.add(run.review.startedAt);
        yield* SubscriptionRef.update(dropped, (count) => count + 1);
        yield* store.remove(run.review).pipe(Effect.ignore);
      } else if (Exit.isFailure(exit)) {
        const finishedAt = yield* nowIso;
        const problem = error instanceof ReviewFailed ? error.why : error instanceof Error ? error.message : "The review failed.";
        if (failed) yield* keep(run, { state: "failed", finishedAt, problem }).pipe(Effect.ignore);
        else if (run.stopped) yield* keep(run, { state: "stopped", finishedAt, ...(run.replaced ? { problem: REPLACED } : {}) }).pipe(Effect.ignore);
      }
      // A check set pending is never left that way, which a required check would turn into a merge
      // nobody can make. One that wasn't a review gives back the word of the head's earlier review, or
      // leaves the head pending as the pass's word, which the pass settles once its pull request goes.
      if (run.checked !== null && unreviewed) {
        // A local model's review never speaks for a head on GitHub.
        const earlier = (yield* store.list(run.review.repo, run.review.number).pipe(Effect.orElseSucceed((): ReadonlyArray<Review> => []))).find((each) => each.headSha === run.review.headSha && each.base === run.review.base && each.local === undefined);
        const word = earlier === undefined ? null : settledStatus(earlier);
        yield* (word === null ? statuses.set(headOf(run), run.checked, ACCOUNT_PAUSED, false) : statuses.set(headOf(run), run.checked, word)).pipe(Effect.ignore);
      } else if (run.checked !== null) yield* setStatus(run, run.checked, wordOf(run, run.review) ?? didntFinish(run.review)).pipe(Effect.ignore);
    }).pipe(Effect.ensuring(Effect.sync(() => runs.delete(keyOf(run.review.repo, run.review.number)))));

  // The account and model a review runs on, as they are when its turn comes, not when it was
  // queued, and recorded on it then, so whatever ends it, it says what it ran on. One whose account
  // is gone, unchosen or not ready on the server pauses reviews, and the review isn't one.
  const turnAccount = (run: Run) =>
    Effect.gen(function* () {
      const now = yield* chosen;
      if (now._tag === "Paused") {
        yield* holding;
        return yield* new NotTried();
      }
      const { account, model } = now;
      if (!(yield* readyOn(account)).available) {
        yield* pauses.failed(ACCOUNT_UNAVAILABLE, accountKey(account));
        return yield* new NotTried();
      }
      run.account = accountKey(account);
      // What ran it, recorded when its turn starts: the account, the model, and whether it's a
      // local model's, which may differ from when it was queued.
      run.local = account.local !== undefined;
      run.posts = now.posts;
      const { local: _was, ...rest } = run.review;
      const ran: Review = { ...rest, model: account.local?.model ?? model, account: { id: account.id, label: account.label }, ...(account.local === undefined ? {} : { local: ranOnLocal(account.local) }) };
      if (ran.model !== run.review.model || ran.account?.id !== run.review.account?.id || ran.account?.label !== run.review.account?.label || ran.local?.model !== run.review.local?.model) {
        run.review = ran;
        yield* store.put(run.review);
      }
      return { label: account.label, model, apiKey: account.apiKey, home: account.home, ...(account.local === undefined ? {} : { local: account.local }) };
    });

  // An automatic review waits while the account is paused, unless a try is due, which it then is.
  // Whether it's quiet is decided here, as it comes up, so one queued in a pause that has lifted since
  // sets its status as any review does. Pressing Review always runs, quiet only while paused.
  const gate = (run: Run) =>
    Effect.gen(function* () {
      if (!run.auto) {
        run.quiet = (yield* pauses.current) !== null;
        return;
      }
      const taken = yield* pauses.take;
      if (taken === "wait") return yield* new NotTried();
      run.quiet = taken === "try";
    });

  // The pause, unless it no longer holds: lifted here once the review account changed, or once
  // one that wasn't ready is. While Claude Code reads as signed out it waits for a sign-in, which
  // `start` refuses on its own until then. A choice reviews need pauses them here, until it's made.
  const holding = Effect.gen(function* () {
    const now = yield* chosen.pipe(Effect.option);
    if (Option.isSome(now) && now.value._tag === "Paused") {
      const { problem } = now.value;
      if ((yield* pauses.current)?.problem.kind !== problem.kind) yield* pauses.failed(problem, problem.kind);
      return yield* pauses.current;
    }
    const held = yield* pauses.current;
    if (held === null) return null;
    if (Option.isNone(now) || now.value._tag === "Paused" || accountKey(now.value.account) !== held.account) {
      yield* pauses.lift(held);
      return null;
    }
    const { available } = yield* readyOn(now.value.account);
    if (held.problem.kind === "unavailable") return available ? yield* pauses.lift(held).pipe(Effect.as(null)) : held;
    return available ? held : yield* pauses.signedOut(held);
  });
  // A pause only a choice ends is never due a try.
  const paused = Effect.gen(function* () {
    const held = yield* holding;
    return held === null ? null : { problem: held.problem, due: !needsChoice(held.problem) && (yield* pauses.due(held)), held };
  });
  const uncounted = Effect.sync((): ReadonlySet<string> => new Set(notReviews));

  const reviewAccount = (account: { readonly id: string; readonly label: string; readonly driver: string }): ReviewAccount => ({ id: account.id, label: account.label, driver: account.driver });
  const account = Effect.gen(function* () {
    const now = yield* chosen;
    const all = yield* accounts.listAll.pipe(Effect.mapError(unreadableAccounts));
    const choices = all.filter((each) => canReview(each.driver)).map(reviewAccount);
    if (now._tag === "Paused") return { chosen: null, choices };
    return { chosen: choices.find((each) => each.id === now.account.id) ?? null, choices, ...(now.account.local === undefined ? {} : { localPosting: now.posts }) };
  });
  // A pause on the account before is lifted on the next look, when `holding` finds it's another.
  const chooseAccount = Effect.fn("ReviewRuns.chooseAccount")(function* (accountId: string) {
    yield* choiceLock.withPermits(1)(
      Effect.gen(function* () {
        const found = yield* accounts.resolve(accountId).pipe(Effect.catch((error) => Effect.fail(new ReviewError({ reason: error.reason === "not_found" ? "account_not_found" : "unreadable" }))));
        if (!canReview(found.driver)) return yield* new ReviewError({ reason: "account_cant_review" });
        yield* choiceFile.choose(accountId);
      }),
    );
    yield* holding;
  });
  const choosing = <A, E>(write: Effect.Effect<A, E>) => choiceLock.withPermits(1)(write);
  const setLocalPosting = Effect.fn("ReviewRuns.setLocalPosting")(function* (post: boolean) {
    const now = yield* chosen;
    if (now._tag === "Paused" || now.account.local === undefined) return yield* new ReviewError({ reason: "not_local" });
    yield* choosing(choiceFile.setPosting(post ? { url: now.account.local.url, model: now.account.local.model } : null));
  });

  const start = Effect.fn("ReviewRuns.start")(function* (repo: string, number: number, options?: StartOptions) {
    const reached = yield* reach;
    if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
    const settings = yield* reviews.settings;
    if (!settings.repos.includes(repo)) return yield* new ReviewError({ reason: "reviews_off" });
    const now = yield* chosen;
    if (now._tag === "Paused") {
      yield* holding;
      return yield* new ReviewError({ reason: "account_unusable", said: pausedSaid(now.problem) });
    }
    const { account } = now;
    const status = yield* readyOn(account);
    if (!status.available) return yield* new ReviewError({ reason: "provider_unavailable", ...(account.local === undefined ? {} : { said: status.fix ?? "The local model's server can't be reached." }) });
    const local = account.local !== undefined;
    const auto = options?.auto === true;
    const held = yield* holding;
    if (!auto && held !== null && (yield* pauses.since(held)) < PRESSED_AGAIN_MS) return yield* new ReviewError({ reason: "account_unusable", said: pausedSaid(held.problem) });
    if (!reached.repos.includes(repo)) return yield* new ReviewError({ reason: reached.problem === null ? "unknown_repo" : "github_unreachable" });
    const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${repo}/pulls/${number}`, reached.token));
    if (reply.kind === "error") return yield* new ReviewError({ reason: "github_unreachable" });
    const pull = reply.kind === "ok" ? pullToReview(repo, reply.body) : null;
    if (pull === null) return yield* new ReviewError({ reason: "pull_not_found" });
    if (pull.state === "closed") return yield* new ReviewError({ reason: "pull_closed" });
    if (pull.state === "merged" && options?.merged !== true) return yield* new ReviewError({ reason: "pull_not_found", said: "That pull request isn't open." });
    const granted = options?.rerunOf;
    if (granted !== undefined && (granted.headSha !== pull.headSha || granted.base !== pull.base)) return yield* new ReviewError({ reason: "pull_not_found", said: "That pull request has moved on since it was listed." });
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const key = keyOf(repo, number);
        const running = runs.get(key);
        // A push replaces a local model's review of an earlier head, which takes long enough that
        // waiting for it would review what's no longer there.
        if (running !== undefined && local && running.local && running.review.headSha !== pull.headSha && running.fiber !== undefined) {
          running.stopped = true;
          running.replaced = true;
          yield* Fiber.interrupt(running.fiber);
        } else if (running !== undefined) return yield* new ReviewError({ reason: "review_running" });
        const review: Review = {
          id: newId(),
          repo,
          number,
          title: pull.title,
          author: pull.author,
          branch: pull.branch,
          base: pull.base,
          headSha: pull.headSha,
          additions: pull.additions,
          deletions: pull.deletions,
          changedFiles: pull.changedFiles,
          state: "queued",
          startedAt: yield* nowIso,
          finishedAt: null,
          model: account.local?.model ?? now.model,
          account: { id: account.id, label: account.label },
          ...(account.local === undefined ? {} : { local: ranOnLocal(account.local) }),
          costUsd: null,
          filesRead: 0,
          score: null,
          impact: null,
          reach: null,
          verdict: null,
          findings: [],
          problem: null,
          ...(pull.state === "merged" ? { merged: true as const } : {}),
        };
        if (options?.charge !== undefined) yield* options.charge(review);
        const run: Run = { review, stopped: false, checked: null, auto, account: accountKey(account), quiet: held !== null, asked: false, local, posts: now.posts };
        // Marked as worked on before it's written, and held until its work has marked it too, so a
        // read in between never takes a queued review for one a restart cut short.
        yield* store.live(
          review.id,
          Effect.gen(function* () {
            yield* store.put(review);
            // One review runs at a time, so one that starts while another is here waits, and its check says so.
            const queue = runs.size > 0 && statusOn(settings, repo, run) && !run.quiet ? setStatus(run, reached.token, QUEUED).pipe(Effect.ignore) : Effect.void;
            runs.set(key, run);
            // Forked into the service's scope, so stopping the server interrupts it. Started at once, so
            // its own mark is in place before the one around it ends.
            run.fiber = yield* store.live(review.id, queue.pipe(Effect.andThen(oneAtATime.withPermits(1)(gate(run).pipe(Effect.andThen(turnAccount(run).pipe(Effect.flatMap((turn) => work(run, pull, turn, settings.rules)))))))).pipe(Effect.onExit((exit) => ended(run, exit)))).pipe(Effect.forkIn(scope, { startImmediately: true }));
          }),
        );
        return review;
      }),
    );
  });

  // One short turn answering a reply to a finding (ReviewAnswers.ts), in the one-at-a-time queue, on
  // the Claude account and model reviews run on, with the review's read-only tools at the head and no
  // linked repository. Once it has its place, and reviews don't wait for the account, `prepare`
  // reads what it's given then, or stops it with null. That, fetching the code and the turn share
  // ANSWER_TURN_MS, so it never holds reviews up long. An account that turns it away pauses reviews
  // as a review's turn does.
  const answerTurnMs = config.timing.answerTurnMs ?? ANSWER_TURN_MS;
  const answerTurn = (repo: string, prepare: Effect.Effect<AnswerInput | null>) =>
    oneAtATime.withPermits(1)(
      Effect.scoped(
        Effect.gen(function* () {
          const now = yield* chosen;
          if (now._tag === "Paused" || (yield* pauses.current) !== null) return { kind: "paused" } satisfies AnswerTurn;
          if (now.account.local !== undefined || !(yield* readyOn(now.account)).available) return { kind: "unrun" } satisfies AnswerTurn;
          const { account, model } = now;
          // The checks, the fetch and the turn share ANSWER_TURN_MS; run out before the turn started,
          // it's `unrun`, neither counted nor done with.
          let started = false;
          const ran = yield* Effect.gen(function* () {
            const input = yield* prepare;
            if (input === null) return { kind: "skipped" } satisfies AnswerTurn;
            const reached = yield* reach;
            if (reached === null || !reached.repos.includes(repo)) return { kind: "unrun" } satisfies AnswerTurn;
            const dir = yield* repoDirectory(join(serverDir, "review-code"), repo);
            if (!(yield* Effect.promise((signal) => fetchCommits(dir, `${gitBase}/${repo}.git`, reached.token, [input.headSha], signal))).ok) return { kind: "unrun" } satisfies AnswerTurn;
            const { mcp } = yield* openTools({ dir, commit: input.headSha, repo, linked: [], linkedOpened: new Set() });
            let said = "";
            started = true;
            const exit = yield* claude
              .runTurn({ systemPrompt: input.systemPrompt, prompt: input.prompt, images: [], mcp, reproduce: false, propose: false, review: true, effort: null, account: { label: account.label, model, apiKey: account.apiKey, home: account.home } })
              .pipe(
                Stream.runForEach((event) => Effect.sync(() => void (event._tag === "Text" && (said = event.text)))),
                Effect.exit,
              );
            if (Exit.isSuccess(exit)) return { kind: "said", text: said } satisfies AnswerTurn;
            const error = Cause.squash(exit.cause);
            if (!(error instanceof ProviderError) || error.account === undefined) return { kind: "failed" } satisfies AnswerTurn;
            yield* pauses.failed(error.account, accountKey(account));
            return { kind: "paused" } satisfies AnswerTurn;
          }).pipe(Effect.timeoutOption(answerTurnMs));
          return Option.getOrElse(ran, (): AnswerTurn => ({ kind: started ? "failed" : "unrun" }));
        }),
      ),
    ).pipe(Effect.orElseSucceed((): AnswerTurn => ({ kind: "unrun" })));

  const stop = Effect.fn("ReviewRuns.stop")(function* (repo: string, number: number) {
    const run = runs.get(keyOf(repo, number));
    if (run === undefined) return yield* new ReviewError({ reason: "no_review" });
    run.stopped = true;
    if (run.fiber) yield* Fiber.interrupt(run.fiber);
    return run.review;
  });

  const running = (repo: string, number: number) => Effect.sync(() => runs.has(keyOf(repo, number)));
  const busy = Effect.sync(() => runs.size > 0);

  // The pull request's newest review, when it's done and its comment waits for a bot pass.
  const waiting = (repo: string, number: number) =>
    store.list(repo, number).pipe(
      Effect.map((kept) => {
        const newest = kept.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
        return newest?.commentWaits === true && newest.state === "done" ? newest : null;
      }),
    );

  // Posted as the App once a pass comes, or under the owner's sign-in once the owner unlinks or turns
  // the relay's GitHub access off. Only the newest review is posted, so an older one never replaces
  // a newer comment. It holds the pull request's place in `runs` while it posts, so a review can't
  // start and post beside it, and reads the newest review again once it holds it, so one that ended
  // while a pass was asked for isn't overwritten. Its findings go on their lines when the pull
  // request's diff still shows them. One that still can't be posted keeps waiting, and the next pass
  // tries again. One on a repository whose posting was turned off since, or a local model's whose
  // switch was, stops waiting and says so,
  // as does a merged pull request's once GitHub no longer has it or it has waited a week.
  const repost = (repo: string, number: number) =>
    Effect.gen(function* () {
      const key = keyOf(repo, number);
      const seen = yield* waiting(repo, number);
      if (seen === null || !waitsForGitHub(seen.commentProblem)) githubTries.delete(key);
      if (seen === null) return null;
      const settings = yield* reviews.settings;
      const reached = yield* reach;
      if (reached === null) return null;
      const on = settings.post.includes(repo);
      // A local model's review posts only while the owner's switch is still on for what ran it.
      const localOn = seen.local === undefined || (yield* postsNow(seen));
      const now = yield* Clock.currentTimeMillis;
      const stale = seen.merged === true && now - Date.parse(seen.finishedAt ?? seen.startedAt) > MERGED_WAIT_MS;
      const stopWith = !on ? POSTING_OFF : !localOn ? LOCAL_POSTING_OFF : stale ? WAITED_A_WEEK : null;
      // Still no pass, and nothing the owner changed: it keeps waiting. Asked before the place is
      // held, since it may wait on the relay. One waiting on GitHub's answer about a link is tried when
      // it's due (githubWait.ts).
      const linkedNow = JSON.stringify(yield* links.of(repo).pipe(Effect.map((view) => view.links), Effect.orElseSucceed(() => null)));
      const tried = githubTries.get(key);
      if (stopWith === null && waitsForGitHub(seen.commentProblem) && !GitHubWait.dueNow(tried, seen.id, linkedNow, now)) return null;
      if (stopWith === null && !waitsForGitHub(seen.commentProblem)) {
        const poster = yield* credential.of(repo, reached.token);
        if (poster.by === "owner" && !poster.chosen) return null;
      }
      const run: Run = { review: seen, stopped: false, checked: null, auto: false, account: "", quiet: false, asked: false, local: false, posts: true };
      const held = yield* lock.withPermits(1)(
        Effect.sync(() => {
          if (runs.has(key)) return false;
          runs.set(key, run);
          return true;
        }),
      );
      if (!held) return null;
      return yield* Effect.gen(function* () {
        const newest = yield* waiting(repo, number);
        if (newest === null) return null;
        const { commentWaits: _waits, commentProblem: _problem, botProblem: _why, ...rest } = newest;
        const stop = (why: string) =>
          Effect.gen(function* () {
            const ended: Review = { ...rest, commentProblem: why };
            githubTries.delete(key);
            yield* store.put(ended);
            return ended;
          });
        if (stopWith !== null) return yield* stop(stopWith);
        run.review = rest;
        const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${repo}/pulls/${number}`, reached.token));
        if (newest.merged === true && ((reply.kind === "refused" && reply.status === 404) || (reply.kind === "error" && reply.status === 410))) return yield* stop(PULL_GONE);
        const pull = reply.kind === "ok" ? openOrMerged(pullToReview(repo, reply.body)) : null;
        const diff = pull === null ? null : yield* Effect.promise(() => pullDiff(config.apiBase, repo, pull.baseSha, newest.headSha, reached.token));
        const lines = commentableLines(diff?.kind === "ok" ? diff.diff : "");
        const posted = yield* postComments(run, reached.token, lines, settings.rules);
        // One waiting on GitHub's answer about a link ends once there's an answer: a refusal is
        // final, and a wait for a bot pass takes over from it.
        const stillUnanswered = posted.commentWaits === true && posted.commentProblem === WAITS_FOR_GITHUB;
        if (stillUnanswered) githubTries.set(key, GitHubWait.afterTry(tried, newest.id, linkedNow, now));
        else githubTries.delete(key);
        if (posted.comment === undefined && (!waitsForGitHub(newest.commentProblem) || stillUnanswered)) return null;
        const review: Review = { ...rest, ...posted };
        yield* store.put(review);
        return review;
      }).pipe(Effect.uninterruptible, Effect.ensuring(Effect.sync(() => runs.delete(key))));
    }).pipe(Effect.orElseSucceed(() => null));

  const read = (repo: string, number: number, canReview: boolean) => store.list(repo, number).pipe(Effect.map((kept) => ({ reviews: kept, canReview })));

  const diff = Effect.fn("ReviewRuns.diff")(function* (repo: string, number: number, headSha: string) {
    const { repos } = yield* reviews.settings;
    if (!repos.includes(repo)) return yield* new ReviewError({ reason: "reviews_off" });
    const kept = yield* store.list(repo, number);
    if (!kept.some((review) => review.headSha === headSha)) return yield* new ReviewError({ reason: "not_reviewed" });
    const reached = yield* reach;
    if (reached === null) return yield* new ReviewError({ reason: "not_connected" });
    if (!reached.repos.includes(repo)) return yield* new ReviewError({ reason: reached.problem === null ? "unknown_repo" : "github_unreachable" });
    const reply = yield* Effect.promise(() => githubRequest(config.apiBase, "GET", `repos/${repo}/pulls/${number}`, reached.token));
    if (reply.kind === "error") return yield* new ReviewError({ reason: "github_unreachable" });
    const pull = reply.kind === "ok" ? openOrMerged(pullToReview(repo, reply.body)) : null;
    if (pull === null) return yield* new ReviewError({ reason: "pull_not_found" });
    const found = yield* Effect.promise(() => pullDiff(config.apiBase, repo, pull.baseSha, headSha, reached.token));
    if (found.kind === "error") return yield* new ReviewError({ reason: "github_unreachable" });
    return { diff: found.kind === "ok" && found.diff.length <= MAX_SENT_DIFF_CHARS ? found.diff : null };
  });

  const reading = (sessionId: string): Effect.Effect<Reading, ToolRefused> => {
    const found = readings.get(sessionId);
    return found === undefined ? Effect.fail({ message: "Only a review's own turn can read its code." }) : Effect.succeed(found);
  };
  const answer = <A>(result: GitResult<A>): Effect.Effect<A, ToolRefused> => (result.ok ? Effect.succeed(result.value) : Effect.fail({ message: result.why }));

  // The code a tool call reads: the head commit, or a linked repository the review was given, by
  // name, which is then recorded as opened. Files read there aren't counted with the pull request's.
  const target = (sessionId: string, repository: string | undefined) =>
    reading(sessionId).pipe(
      Effect.flatMap((found): Effect.Effect<{ readonly dir: string; readonly commit: string; readonly head: boolean; readonly found: Reading }, ToolRefused> => {
        if (repository === undefined) return Effect.succeed({ dir: found.dir, commit: found.commit, head: true, found });
        const linked = found.linked.find((each) => each.repo.toLowerCase() === repository.toLowerCase());
        if (linked === undefined) return Effect.fail({ message: `${repository} isn't a repository linked to this one. list_linked_repositories names those this review may read.` });
        found.linkedOpened.add(linked.repo);
        return Effect.succeed({ dir: linked.dir, commit: linked.commit, head: false, found });
      }),
    );
  const readFile = (sessionId: string, path: string, from: number | undefined, to: number | undefined, repository?: string) =>
    target(sessionId, repository).pipe(
      Effect.flatMap((at) =>
        Effect.promise((signal) => readLines(at.dir, at.commit, path, from ?? 1, to ?? (from ?? 1) + MAX_READ_LINES - 1, signal)).pipe(
          Effect.flatMap(answer),
          Effect.tap(() => Effect.sync(() => void (at.head && at.found.opened.add(path)))),
        ),
      ),
    );
  const search = (sessionId: string, pattern: string, options: { readonly glob?: string | undefined; readonly ignoreCase?: boolean | undefined }, repository?: string) =>
    target(sessionId, repository).pipe(Effect.flatMap((at) => Effect.promise((signal) => searchLines(at.dir, at.commit, pattern, options, signal))), Effect.flatMap(answer));
  const listFiles = (sessionId: string, glob: string | undefined, repository?: string) =>
    target(sessionId, repository).pipe(Effect.flatMap((at) => Effect.promise((signal) => listPaths(at.dir, at.commit, glob, signal))), Effect.flatMap(answer));
  const linkedOf = (sessionId: string) => reading(sessionId).pipe(Effect.map((found) => found.linked.map((each) => ({ repository: each.repo, commit: each.commit, about: each.note }))));
  const reviewed = (sessionId: string) => reading(sessionId).pipe(Effect.map(({ dir, commit, repo }) => ({ dir, commit, repo })));
  const submit = (sessionId: string, review: SubmittedReview) => reading(sessionId).pipe(Effect.map((found) => void (found.submitted = review)));

  return ReviewRuns.of({ read, diff, start, stop, running, busy, paused, account, chooseAccount, choosing, setLocalPosting, accountChanged: choiceFile.changed, uncounted, uncountedChanged: SubscriptionRef.changes(dropped), repost, readFile, search, listFiles, linkedOf, reviewed, submit, answerTurn });
});

export const layer = Layer.effect(ReviewRuns, make);
