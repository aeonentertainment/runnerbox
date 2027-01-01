import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GitHubAppName } from "./github.ts";
import { RepoName } from "./history.ts";
import { LinkedRead, LinkedSkipped } from "./reviewLinks.ts";

// Code review: the open pull requests on the repositories the owner picked, read through the
// server's sign-in to GitHub (github.ts), on the repositories the App is installed on.

// A repository the App is installed on, whether the owner turned reviews on for it, and whether a
// finished review is posted on its pull request. A server older than posting leaves `post` out.
export const ReviewRepo = Schema.Struct({ repo: RepoName, review: Schema.Boolean, post: Schema.optionalKey(Schema.Boolean) });
export type ReviewRepo = typeof ReviewRepo.Type;

// What the owner tells reviews beyond which repositories: which pull requests are reviewed unasked,
// which files are left out, how much the reviewer reports, and anything else it should know.
// Pressing Review ignores the first group. A server older than rules leaves them out of the view.
const Patterns = Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))).check(Schema.isMaxLength(50));
export const ReviewStrictness = Schema.Literals(["low", "medium", "high"]);
export type ReviewStrictness = typeof ReviewStrictness.Type;
export const ReviewRules = Schema.Struct({
  onPush: Schema.Boolean,
  drafts: Schema.Boolean,
  skipAuthors: Patterns,
  skipTitles: Patterns,
  skipLabels: Patterns,
  ignoreFiles: Patterns,
  strictness: ReviewStrictness,
  instructions: Schema.String.check(Schema.isMaxLength(2000)),
  // Rules added later fill in their default, so settings saved before them still read.
  inline: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  status: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  // Whether the reviewer may read the installed packages the repository's lockfiles pin, fetched
  // from the public registry by name and version.
  packages: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  // Whether a finding left on its lines carries its fix as a suggestion GitHub can commit.
  suggestions: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  // Whether a reply to a finding left on its lines, from someone who can write, gets an answer.
  answers: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  // Whether the reviewer reads the issues the pull request closes or says it's part of, to check the change against.
  issues: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
});
export type ReviewRules = typeof ReviewRules.Type;
export const DEFAULT_REVIEW_RULES: ReviewRules = { onPush: true, drafts: false, skipAuthors: [], skipTitles: [], skipLabels: [], ignoreFiles: [], strictness: "medium", instructions: "", inline: true, status: true, packages: true, suggestions: true, answers: true, issues: true };
// A pattern list as clients edit it: one line, comma separated.
export const patternsText = (patterns: ReadonlyArray<string>) => patterns.join(", ");
export const patternsFromText = (text: string) => [...new Set(text.split(",").map((part) => part.trim().slice(0, 200)).filter((part) => part !== ""))].slice(0, 50);

// The daily number's bounds, which clients offer as they are.
export const REVIEW_AUTO_PER_DAY = { minimum: 1, maximum: 500 } as const;

// How many reviews start unasked in any 24 hours, and how many changed lines outside lockfiles and
// generated files a pull request may have and still be reviewed. Kept apart from the rules, so an
// app from before limits, which saves rules whole, can't put them back to their defaults. Past
// 5,000 lines the diff and the code the reviewer reads no longer fit in one turn.
// `noDailyLimit` turns the day's limit off, keeping `autoPerDay` for when it's turned on again. Left
// out, the limit holds: an app from before it saves limits without it, and can only be saving a
// number, so that turns the limit back on.
export const ReviewLimits = Schema.Struct({
  autoPerDay: Schema.Int.check(Schema.isBetween(REVIEW_AUTO_PER_DAY)),
  noDailyLimit: Schema.optionalKey(Schema.Boolean),
  maxChangedLines: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 5000 })),
});
export type ReviewLimits = typeof ReviewLimits.Type;
export const DEFAULT_REVIEW_LIMITS: ReviewLimits = { autoPerDay: 40, maxChangedLines: 3000 };

export const RuleSkip = Schema.Literals(["author", "title", "label"]);
export type RuleSkip = typeof RuleSkip.Type;

export const PullNumber = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000_000 }));

export const ReviewImpact = Schema.Literals(["low", "medium", "high", "critical"]);
export const ReviewPriority = Schema.Literals(["P1", "P2"]);

// One defect the reviewer verified. P1 should be fixed before merging; P2 is real but narrow.
export const ReviewFinding = Schema.Struct({
  // The priority, path and title it was first reported under, which name it across a pull request's
  // reviews, set when a later review reports it again, in any words. Left out until then, when its
  // own name it.
  first: Schema.optionalKey(Schema.Struct({ priority: ReviewPriority, path: Schema.String, title: Schema.String })),
  priority: ReviewPriority,
  // The symptom as a person would see it, in a few words.
  title: Schema.String,
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.Int,
  body: Schema.String,
  // The case that shows it, apart from `body`, when the reviewer named one. Older reviews have none.
  shows: Schema.optionalKey(Schema.String),
  // The rule of the repository's AGENTS.md or CLAUDE.md it breaks, in the server's text of it, and
  // that file's path, as read at the base commit. A finding with a rule is a rule finding, not a
  // bug's. One from before rule files were read at the base leaves the path out.
  rule: Schema.NullOr(Schema.String),
  ruleFile: Schema.optionalKey(Schema.String),
  // The issue of its own repository whose request it says the change misses or contradicts, and the
  // words that ask, in the server's text of that issue.
  issue: Schema.optionalKey(Schema.Struct({ number: Schema.Int, quote: Schema.String })),
  // The lines it points at, as they are at the reviewed commit. Empty when they couldn't be read.
  code: Schema.Array(Schema.Struct({ line: Schema.Int, text: Schema.String })),
  // The reviewer's own lines to put in place of startLine to endLine, when a few would fix it. Code
  // someone may copy, so the server leaves out any that holds characters a reader can't see. It's
  // shown in the app alone, as text, and never posted or applied.
  replacement: Schema.optionalKey(Schema.String),
  // The commit an earlier review found it on, when this review carried it open without reporting it
  // again: its lines and code are that commit's. Left out for a finding the review reported itself.
  commit: Schema.optionalKey(Schema.String),
  // The GitHub IDs of the repositories that weren't public that the review which found it had opened
  // through links: it may have quoted their code, so it's posted, or given to a later reviewer, only
  // while the rule for each still holds.
  linkedFrom: Schema.optionalKey(Schema.Array(Schema.Int)),
});
export type ReviewFinding = typeof ReviewFinding.Type;

// The longest rule the owner can keep (MemoryRuleText).
export const MAX_RULE_TEXT = 500;

// The rule "Not a problem" drafts for a finding. Kept word for word from that finding's pull
// request, it dismisses the finding there, which the server matches against this same sentence.
// It names the priority, so a rule drafted on a P2 never dismisses a P1 of the same title and path.
// A title past 80 characters, and then a path too long for the rest to fit in a rule, are cut,
// keeping the path's end, so the sentence always fits and both sides cut it the same way.
export const notAProblemRule = (finding: Pick<ReviewFinding, "priority" | "path" | "title">) => {
  const sentence = (title: string, path: string) => `"${title}" (${finding.priority}) in ${path} isn't a problem; don't report it.`;
  const title = finding.title.length > 80 ? `${finding.title.slice(0, 79)}…` : finding.title;
  const room = MAX_RULE_TEXT - sentence(title, "").length;
  return sentence(title, finding.path.length > room ? `…${finding.path.slice(-(room - 1))}` : finding.path);
};

// One step of how a change flows, from one part of the system to another, as the reviewer read it.
// How a pull request names an issue: GitHub says it closes it, or its description says it's part of it.
export const ReviewIssueRelation = Schema.Literals(["closes", "part-of"]);
export type ReviewIssueRelation = typeof ReviewIssueRelation.Type;

export const ReviewFlowStep = Schema.Struct({ from: Schema.String, to: Schema.String, says: Schema.String });
export type ReviewFlowStep = typeof ReviewFlowStep.Type;

// How much of a change a review on a local model read: the parts of the changed files it had to
// read, those every question was answered for, and the bugs it suspected but couldn't prove or rule
// out. It never says the change is clean however much it read: a local model misses bugs.
// `unread` names the files it left out, whole or in part, the first few by path; reviews from before
// it say only how many parts.
export const ReviewCoverage = Schema.Struct({
  parts: Schema.Int,
  read: Schema.Int,
  unsettled: Schema.Int,
  unread: Schema.optionalKey(Schema.Struct({ files: Schema.Int, named: Schema.Array(Schema.Struct({ path: Schema.String, whole: Schema.Boolean })) })),
});
export type ReviewCoverage = typeof ReviewCoverage.Type;

// Whether a review may say there's nothing to fix, set a passing status or call a pull request safe
// to merge: only one on Claude. A local model's gives findings, never an all-clear.
export const mayClear = (review: { readonly local?: unknown }) => review.local === undefined;

// `queued` waits for the review ahead of it. `stopped` is the owner's stop; `failed` says why in `problem`.
export const ReviewState = Schema.Literals(["queued", "running", "done", "failed", "stopped"]);
export type ReviewState = typeof ReviewState.Type;

// One review of one commit of a pull request. It's kept on the server, and posted on the pull
// request as one comment when the owner turned that on for the repository.
export const Review = Schema.Struct({
  id: Schema.String,
  repo: RepoName,
  number: Schema.Int,
  title: Schema.String,
  author: Schema.String,
  branch: Schema.String,
  base: Schema.String,
  headSha: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  changedFiles: Schema.Int,
  state: ReviewState,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  model: Schema.String,
  // The account it ran on, as it was when its turn came. Left out by reviews from before this was kept.
  account: Schema.optionalKey(Schema.Struct({ id: Schema.String, label: Schema.String })),
  costUsd: Schema.NullOr(Schema.Number),
  // How many different files the reviewer opened beyond the diff.
  filesRead: Schema.Int,
  // 5 is safe to merge with no findings, 1 should not merge. Null until the review is done.
  score: Schema.NullOr(Schema.Int),
  impact: Schema.NullOr(ReviewImpact),
  // What the change touches, and what to do before merging, a sentence each.
  reach: Schema.NullOr(Schema.String),
  verdict: Schema.NullOr(Schema.String),
  // The pull request's open findings as of this review: what it found, and what earlier reviews
  // found that no review has said no longer holds, so a review never reads as clean beside a
  // finding still open on the pull request.
  findings: Schema.Array(ReviewFinding),
  // Earlier reviews' open findings that this one found fixed, or no longer holding. Left out when none.
  fixed: Schema.optionalKey(Schema.Array(ReviewFinding)),
  // Earlier findings of this pull request the owner said weren't a problem, with a rule drafted
  // on it and kept as drafted. Kept here while the rule is, so one whose rule is removed is open again.
  dismissed: Schema.optionalKey(Schema.Array(ReviewFinding)),
  // How many of its open findings from earlier reviews the reviewer wasn't given to check, past the
  // most it's given, lowest priority and oldest first. They're still in `findings`. Left out when none.
  unchecked: Schema.optionalKey(Schema.Int),
  // How many open findings from earlier reviews it dropped, past the most a review keeps, lowest
  // priority and oldest first. They're no longer in `findings` or counted. Left out when none.
  dropped: Schema.optionalKey(Schema.Int),
  // What the change does, in a few sentences, and how it flows, when the reviewer said. A review
  // from before these, or one whose change has no flow worth drawing, leaves them out.
  summary: Schema.optionalKey(Schema.String),
  flow: Schema.optionalKey(Schema.Array(ReviewFlowStep)),
  problem: Schema.NullOr(Schema.String),
  // The repository's own brief it was told: the files of `.runnerbox/review/` used, read at the
  // base commit, and what was cut or left out, in the server's words. Left out when the repository has none.
  // `skipped` names the brief files whose front matter matched none of the change.
  brief: Schema.optionalKey(Schema.Struct({ commit: Schema.String, files: Schema.Array(Schema.String), cut: Schema.Array(Schema.String), skipped: Schema.optionalKey(Schema.Array(Schema.String)) })),
  // The AGENTS.md and CLAUDE.md files it checked the change against, by path, read at the base
  // commit, and what was cut or left out, in the server's words. Left out when the repository has
  // none and nothing was left out.
  ruleFiles: Schema.optionalKey(Schema.Struct({ commit: Schema.String, files: Schema.Array(Schema.String), cut: Schema.Array(Schema.String) })),
  // The issues of its own repository it checked the change against, and why it couldn't read them,
  // in the server's words. Left out when the pull request names none, or reading issues is off.
  issues: Schema.optionalKey(Schema.Struct({ read: Schema.Array(Schema.Struct({ number: Schema.Int, relation: ReviewIssueRelation })), problem: Schema.optionalKey(Schema.String) })),
  // The linked repositories the reviewer opened, each at the commit it read, and those it couldn't be
  // given at this review, with why, for the owner only: never posted. Left out when there were none.
  linked: Schema.optionalKey(Schema.Array(LinkedRead)),
  // The GitHub IDs of the linked repositories that weren't public whose code this review's words may
  // hold: those it opened, and those its reviewer was shown earlier findings from. Its summary, flow
  // and verdict are posted only while the rule for each still holds.
  linkedFrom: Schema.optionalKey(Schema.Array(Schema.Int)),
  linkedSkipped: Schema.optionalKey(Schema.Array(LinkedSkipped)),
  // The comment it was posted as on the pull request, when it was.
  comment: Schema.optionalKey(Schema.Struct({ id: Schema.Int, url: Schema.String })),
  // The findings it left on their lines, by the priority, path and title each was first reported
  // under, so a later review of the same pull request doesn't leave the same one again.
  postedInline: Schema.optionalKey(Schema.Array(Schema.String)),
  // Why its status check couldn't be set on the reviewed commit, when posting is on.
  statusProblem: Schema.optionalKey(Schema.String),
  // Why it couldn't be posted, when posting is on and GitHub didn't take it.
  commentProblem: Schema.optionalKey(Schema.String),
  // Who posted its comment and findings: the App, with a bot pass from the linked relay, or the
  // owner's own sign-in. Left out by reviews posted before this was kept, which were the owner's.
  postedAs: Schema.optionalKey(Schema.Literals(["bot", "owner"])),
  // Why it was posted under the owner's sign-in when the App was to post it: the relay gave no pass,
  // or GitHub refused the one it gave.
  botProblem: Schema.optionalKey(Schema.String),
  // Its comment waits for a bot pass: the pull request's summary is the App's, and the owner's
  // sign-in doesn't post over it while the relay fails. It's posted as the App once the relay gives
  // one, or under the owner's sign-in once the owner turns the relay's GitHub access off or unlinks.
  // Or GitHub didn't answer whether what it read in a linked repository may be posted, which each
  // pass asks again.
  commentWaits: Schema.optionalKey(Schema.Literal(true)),
  // Its pull request had merged when it started, so it read the head and base it merged with and
  // what it found is already on the base branch. Left out by every review of an open one.
  merged: Schema.optionalKey(Schema.Literal(true)),
  // Open findings from earlier reviews this one didn't check again, kept apart from its own and
  // outside its count, as a review on a local model leaves them. Left out by every other review.
  carried: Schema.optionalKey(Schema.Array(ReviewFinding)),
  // A review on a model on the owner's own hardware, by its name, and the address of the machine
  // it ran on, as its account names it. Left out by every other.
  local: Schema.optionalKey(Schema.Struct({ model: Schema.String, at: Schema.optionalKey(Schema.String) })),
  // How much of the change a local model's review read. Left out by a Claude review, which reads it whole.
  coverage: Schema.optionalKey(ReviewCoverage),
  // While it runs, the parts read so far, of how many.
  progress: Schema.optionalKey(Schema.Struct({ read: Schema.Int, of: Schema.Int })),
});
export type Review = typeof Review.Type;

// The newest review of a pull request, as its row in the list shows it.
export const ReviewSummary = Schema.Struct({
  id: Schema.String,
  state: ReviewState,
  headSha: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  score: Schema.NullOr(Schema.Int),
  impact: Schema.NullOr(ReviewImpact),
  p1: Schema.Int,
  p2: Schema.Int,
  // A local model's review, which never makes a pull request safe to merge.
  local: Schema.optionalKey(Schema.Literal(true)),
});
export type ReviewSummary = typeof ReviewSummary.Type;

// What a pull request changed as of one commit a review read, as a unified diff. Null when it's too
// big to send, so a client shows each finding's own lines instead.
export const ReviewedCommit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
export const ReviewDiff = Schema.Struct({ diff: Schema.NullOr(Schema.String) });
export type ReviewDiff = typeof ReviewDiff.Type;

// A pull request's reviews, the newest first.
// A local model's are apart in `localReviews`, which an older app doesn't read (`localOnWire.ts`).
export const PullReviews = Schema.Struct({ reviews: Schema.Array(Review), localReviews: Schema.optionalKey(Schema.Array(Review)), canReview: Schema.Boolean });
export type PullReviews = typeof PullReviews.Type;

export const ReviewModel = Schema.Struct({ id: Schema.String, label: Schema.String });

// `waiting` is queued for a runner, or held by GitHub before it's given one.
export const CheckState = Schema.Literals(["passed", "failed", "running", "waiting", "skipped", "cancelled"]);
export type CheckState = typeof CheckState.Type;

// One job that ran, or will run, on a pull request's head commit: its newest attempt.
export const Check = Schema.Struct({
  name: Schema.String,
  workflow: Schema.NullOr(Schema.String),
  state: CheckState,
  startedAt: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Number),
  // False when it shows what happened but doesn't decide where the pull request stands, as a job
  // whose run concluded otherwise. An older server leaves it out, and every check decides.
  decides: Schema.optionalKey(Schema.Literal(false)),
});
export type Check = typeof Check.Type;

export const PullRequest = Schema.Struct({
  repo: RepoName,
  number: Schema.Int,
  title: Schema.String,
  author: Schema.String,
  branch: Schema.String,
  base: Schema.String,
  headSha: Schema.String,
  draft: Schema.Boolean,
  openedAt: Schema.String,
  updatedAt: Schema.String,
  // Its newest review, when it has one. A server that can't review leaves it out.
  review: Schema.optionalKey(ReviewSummary),
  // Its newest review instead, when that's a local model's: a key of its own, so an older app,
  // which would read it as Claude's, sees none (`localOnWire.ts`).
  localReview: Schema.optionalKey(ReviewSummary),
  // Why it's never reviewed unasked: a draft, a bot's, or from a fork. Pressing Review still works.
  skipped: Schema.optionalKey(Schema.Literals(["draft", "bot", "fork"])),
  // Skipped by one of the owner's rules. A separate key, so an older client still reads the view.
  skippedBy: Schema.optionalKey(RuleSkip),
  // Its head commit's checks, from this machine's job history and GitHub. An older server leaves it out.
  checks: Schema.optionalKey(Schema.Array(Check)),
});
export type PullRequest = typeof PullRequest.Type;

// A pull request merged in the last week with no review of its merged head, or reviewed after merging
// (`review`). `ended`: a week passed without one, so only pressing Review reviews it now.
export const MergedPullRequest = Schema.Struct({
  repo: RepoName,
  number: Schema.Int,
  title: Schema.String,
  author: Schema.String,
  branch: Schema.String,
  base: Schema.String,
  headSha: Schema.String,
  openedAt: Schema.String,
  mergedAt: Schema.String,
  review: Schema.optionalKey(ReviewSummary),
  localReview: Schema.optionalKey(ReviewSummary),
  ended: Schema.optionalKey(Schema.Literal(true)),
});
export type MergedPullRequest = typeof MergedPullRequest.Type;

// An account reviews may run on, as the owner picks it.
export const ReviewAccount = Schema.Struct({ id: Schema.String, label: Schema.String, driver: Schema.String });
export type ReviewAccount = typeof ReviewAccount.Type;

export const ReviewsView = Schema.Struct({
  // The App reviews read through, or null until the server is signed in to GitHub.
  app: Schema.NullOr(GitHubAppName),
  repos: Schema.Array(ReviewRepo),
  // Open pull requests on the repositories with reviews on, the most recently changed first.
  pulls: Schema.Array(PullRequest),
  // Why the lists may be short or out of date, such as GitHub not answering.
  problem: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(Schema.String),
  // Whether this session may turn a repository on.
  canConfigure: Schema.Boolean,
  // Whether this session may start and stop reviews, which run on the owner's Claude account.
  canReview: Schema.optionalKey(Schema.Boolean),
  // The model reviews run on, and the ones to pick from.
  model: Schema.optionalKey(Schema.String),
  // The account reviews run on, null once it's gone, and every account that can review. A server
  // older than the choice leaves them out.
  account: Schema.optionalKey(Schema.NullOr(ReviewAccount)),
  accounts: Schema.optionalKey(Schema.Array(ReviewAccount)),
  // Whether reviews on the chosen local model are posted to GitHub, which they aren't until the
  // owner turns it on. Left out while reviews run on Claude.
  localPosting: Schema.optionalKey(Schema.Boolean),
  models: Schema.optionalKey(Schema.Array(ReviewModel)),
  // True once as many reviews as a day allows have started unasked. Pressing Review still works.
  autoPaused: Schema.optionalKey(Schema.Boolean),
  // Why reviews wait for the Claude account on the server, in its words, while they do. `problem`
  // says it too, for clients older than this. A server older than the pause leaves it out.
  paused: Schema.optionalKey(Schema.String),
  rules: Schema.optionalKey(ReviewRules),
  // A server older than limits leaves them out.
  limits: Schema.optionalKey(ReviewLimits),
  // On the same repositories as `pulls`, newest merge first, at most MERGED_SHOWN for each. A server
  // older than reviews after merging leaves it out.
  merged: Schema.optionalKey(Schema.Array(MergedPullRequest)),
});
export type ReviewsView = typeof ReviewsView.Type;
export const MERGED_SHOWN = 100;

// What reviews found over a window, from the reviews the server keeps. Days are UTC dates.
export const ReviewInsightsDay = Schema.Struct({ day: Schema.String, first: Schema.Int, again: Schema.Int, p1: Schema.Int, p2: Schema.Int });
// One finding, counted once however many reviews of its pull request repeat it. `addressed` is
// whether a later review of the pull request stopped reporting it, or null before there is one.
export const CaughtFinding = Schema.Struct({
  priority: ReviewPriority,
  title: Schema.String,
  path: Schema.String,
  repo: RepoName,
  number: Schema.Int,
  pullTitle: Schema.String,
  foundAt: Schema.String,
  addressed: Schema.NullOr(Schema.Boolean),
});
export type CaughtFinding = typeof CaughtFinding.Type;
export const ReviewInsights = Schema.Struct({
  days: Schema.Array(ReviewInsightsDay),
  pulls: Schema.Int,
  reviews: Schema.Int,
  // Of `reviews`, how many ran on a local model, whose finding nothing isn't an all-clear. An older
  // server leaves it out.
  localReviews: Schema.optionalKey(Schema.Int),
  repos: Schema.Array(Schema.Struct({ repo: RepoName, reviews: Schema.Int, findings: Schema.Int })),
  // The newest first, at most a few hundred.
  findings: Schema.Array(CaughtFinding),
});
export type ReviewInsights = typeof ReviewInsights.Type;

// What the reviewer of a repository always keeps in mind: rules the owner wrote, or kept from a
// finding they said wasn't a problem. They're the owner's words, told to every review of it.
export const MemoryRuleText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_RULE_TEXT));
// The pull request a rule was kept from, by "Not a problem" on one of its findings.
export const MemoryRuleFrom = Schema.Struct({ number: PullNumber });
export type MemoryRuleFrom = typeof MemoryRuleFrom.Type;
// `linkedFrom` are the marks (ReviewFinding.linkedFrom) of the finding a rule was drafted from,
// whose title it copies, or of every marked finding on that pull request when its words match no
// draft. A marked rule is never told to a reviewer, since a review told it wouldn't be marked; it
// only dismisses its finding on its own pull request. Rewording keeps them. Rules kept before marks
// were have none.
export const MemoryRule = Schema.Struct({ id: Schema.String.check(Schema.isMaxLength(40)), text: MemoryRuleText, addedAt: Schema.String, from: Schema.optionalKey(MemoryRuleFrom), linkedFrom: Schema.optionalKey(Schema.Array(Schema.Int)) });
export type MemoryRule = typeof MemoryRule.Type;
export const RepoMemory = Schema.Struct({ repo: RepoName, rules: Schema.Array(MemoryRule) });
export type RepoMemory = typeof RepoMemory.Type;
export const MAX_MEMORY_RULES = 100;

// What the server says for each reason a review action failed. A reason can carry words of its own
// instead, such as which repository it was about.
const REVIEW_ERROR_SAYS = {
  unreadable: "Couldn't read or write the review settings on the server.",
  github_unreachable: "The server couldn't get an answer from GitHub. Try again in a minute.",
  not_connected: "The server isn't signed in to GitHub. Sign in under Settings, GitHub.",
  unknown_repo: "The App isn't installed on that repository.",
  reviews_off: "Reviews are off for that repository. Turn them on under Repositories.",
  pull_not_found: "That pull request isn't open or merged, or the App can't see it.",
  pull_closed: "That pull request was closed without merging, so there's nothing to review.",
  review_running: "A review of that pull request is already running.",
  not_reviewed: "No review of that pull request read that commit.",
  no_review: "No review of that pull request is running.",
  provider_unavailable: "Claude Code isn't ready on the server's machine. Check Settings, Providers.",
  account_unusable: "The Claude account on the server can't be used right now. Reviews start again once it works.",
  model_not_offered: "Reviews can't run on that model.",
  account_not_found: "That account isn't on the server any more.",
  account_cant_review: "That account's provider can't run reviews.",
  not_local: "Reviews run on Claude, which posts as each repository's switch says. This one is for a local model.",
  memory_full: "That repository already has as many rules as it can keep. Remove one first.",
  account_not_approved: "The machine's owner hasn't approved that repository's account for Connect.",
  link_refused: "That repository can't be linked to this one.",
  // Both repositories aren't public, and the one being linked anew lacks the owner's tick, which an app offers then.
  link_unconfirmed: "Neither repository is public. Link it only once you confirm everyone who can read this one may see what's in the other.",
  rules_reach_unapproved: "Rules apply to every repository with reviews on, and one of them is in an account the machine's owner hasn't approved for Connect. Only the machine's owner can approve it or turn its reviews off.",
} as const;
export type ReviewErrorReason = keyof typeof REVIEW_ERROR_SAYS;
const SAYS: ReadonlyMap<string, string> = new Map(Object.entries(REVIEW_ERROR_SAYS));

// `reason` reads as any short name, so a client older than a reason still decodes the error, and
// `said` carries the server's words for it, which such a client shows. The server always sends
// both; an error from a server older than `said` reads the words this build knows for its reason.
export class ReviewError extends Schema.TaggedError<ReviewError>()("ReviewError", {
  reason: Schema.String.check(Schema.isMaxLength(64)),
  said: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
}) {
  constructor(props: { readonly reason: ReviewErrorReason; readonly said?: string }, options?: Schema.MakeOptions) {
    super({ reason: props.reason, said: props.said ?? REVIEW_ERROR_SAYS[props.reason] }, options);
  }

  override get message() {
    return this.said ?? SAYS.get(this.reason) ?? `The server refused the request (${this.reason}).`;
  }
}
