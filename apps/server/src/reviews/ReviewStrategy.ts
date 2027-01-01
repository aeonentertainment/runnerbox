import type { ReviewCoverage, ReviewFinding, ReviewRules } from "@runnerbox/contracts";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { SubmittedReview } from "../mcp/reviewTool.ts";
import type { TurnAccount } from "../threads/provider/ProviderAdapter.ts";
import type { PullIssue } from "./issues/pullIssues.ts";
import type { PullToReview } from "./pullRequests.ts";
import type { Brief } from "./reviewBrief.ts";
import type { RuleFiles } from "./ruleFiles.ts";

// What a review is given, before any of it is put to a model: the pull request, the diff it may
// read, the brief and rule files from the base, the issues it names, the open findings earlier
// reviews left, the owner's rules and remembered rules, the head commit's code in a bare repository, and the account it runs on.
// The code a review reads: the pull request's repository at its head commit, and the repositories
// the owner linked to it, each at its default branch's head, with `linkedOpened` filled in with the
// ones the reviewer opens, for the review to record.
export type LinkedCode = { readonly repo: string; readonly dir: string; readonly commit: string; readonly note: string; readonly id: number; readonly public: boolean };
export type ReviewedCode = { readonly dir: string; readonly commit: string; readonly repo: string; readonly linked: ReadonlyArray<LinkedCode>; readonly linkedOpened: Set<string> };

export type ReviewMaterial = {
  readonly pull: PullToReview;
  readonly diff: string;
  readonly brief: Brief | null;
  readonly ruleFiles: RuleFiles | null;
  // Empty when reading issues is off, none was named, or none could be read.
  readonly issues: ReadonlyArray<PullIssue>;
  readonly earlier: ReadonlyArray<ReviewFinding>;
  readonly rules: ReviewRules;
  readonly remembered: ReadonlyArray<string>;
  readonly code: ReviewedCode;
  readonly account: TurnAccount;
  // How long the review may take. A strategy that reads the change in parts stops politely by then,
  // keeping what it proved, and says what it didn't read.
  readonly limitMs: number;
};

// What a strategy hands back: the findings it reports, and whatever else it can say. One that
// can't judge the change as a whole leaves its score and verdict out rather than invent them.
// `coverage` when it read the change in parts, so less than all of it may have been read.
export type ReviewResult = Pick<SubmittedReview, "findings"> & Partial<Omit<SubmittedReview, "findings">> & { readonly costUsd: number | null; readonly filesRead: number; readonly coverage?: ReviewCoverage };

// `asked` runs once the account has been asked something, which only then says whether it works.
// `progress` as it reads the change in parts: how many are read, of how many.
export type ReviewHooks = { readonly asked: Effect.Effect<void>; readonly progress: (read: number, of: number) => Effect.Effect<void> };

// One way to review a change: a Claude turn, or a local model's steps. ReviewRuns gives it the
// material and keeps everything around it: queueing, limits, grounding findings on the diff and
// the rule files, earlier findings, posting and the status.
export type ReviewStrategy<E> = (material: ReviewMaterial, hooks: ReviewHooks) => Effect.Effect<ReviewResult, E, Scope.Scope>;
