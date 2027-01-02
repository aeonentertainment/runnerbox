import type { PullRequest } from "@runnerbox/contracts";
import type { ListedPull } from "./autoReview.ts";
import type { MergedPull } from "./owedReviews.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { COMMIT_ID } from "./gitObjects.ts";
import { baseName } from "./statusContext.ts";

const TITLE_CHARS = 200;
export const NAME_CHARS = 100;

// GitHub's reply is outside input: only these fields are read, and anything else is ignored.
const Pulls = Schema.Array(
  Schema.Struct({
    number: Schema.Int,
    title: Schema.String,
    draft: Schema.optionalKey(Schema.Boolean),
    user: Schema.NullOr(Schema.Struct({ login: Schema.String, type: Schema.optionalKey(Schema.String) })),
    head: Schema.Struct({ ref: Schema.String, sha: Schema.String, repo: Schema.optionalKey(Schema.NullOr(Schema.Struct({ full_name: Schema.String }))) }),
    base: Schema.Struct({ ref: Schema.String }),
    labels: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String }))),
    created_at: Schema.String,
    updated_at: Schema.String,
    merged_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
type ListedReply = (typeof Pulls.Type)[number];

// One pull request as GitHub describes it alone, which adds what a review needs to what the list has.
const Pull = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  merged_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  draft: Schema.optionalKey(Schema.Boolean),
  user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  base: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  additions: Schema.Int,
  deletions: Schema.Int,
  changed_files: Schema.Int,
  created_at: Schema.String,
  updated_at: Schema.String,
});
const DESCRIPTION_CHARS = 8000;

// `state` is where the pull request stands. Once it merged or closed, GitHub keeps its head and base
// as they were then: the base is the branch's commit it was last compared with, never the branch's
// tip today, so the diff between them is still what the pull request changed.
export type PullToReview = PullRequest & {
  readonly state: "open" | "merged" | "closed";
  readonly description: string;
  readonly baseSha: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
};

// One line, without control characters or runs of spaces, cut to `max`: a title or branch is
// whatever its author typed.
export const oneLine = (text: string, max: number) => {
  const clean = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).toWellFormed()}…` : clean;
};

const listedOf = (repo: string, pull: ListedReply): ListedPull => ({
  repo,
  number: pull.number,
  title: oneLine(pull.title, TITLE_CHARS),
  author: oneLine(pull.user?.login ?? "ghost", NAME_CHARS),
  branch: oneLine(pull.head.ref, NAME_CHARS),
  base: baseName(pull.base.ref),
  headSha: COMMIT_ID.test(pull.head.sha) ? pull.head.sha : "",
  draft: pull.draft ?? false,
  openedAt: pull.created_at,
  updatedAt: pull.updated_at,
  bot: pull.user?.type === "Bot" || (pull.user?.login.endsWith("[bot]") ?? false),
  // Only a head GitHub names as this repository's own isn't a fork's. One it doesn't name, or
  // names as null once a fork was deleted, is treated as a fork's.
  fork: pull.head.repo?.full_name !== repo,
  labels: (pull.labels ?? []).map((label) => oneLine(label.name, NAME_CHARS)),
});

// The open pull requests in one repository's reply, or null when the reply isn't a list of them.
export function pullsOf(repo: string, body: unknown): ReadonlyArray<ListedPull> | null {
  return Option.match(Schema.decodeUnknownOption(Pulls)(body), { onNone: () => null, onSome: (pulls) => pulls.map((pull) => listedOf(repo, pull)) });
}

// One page of a repository's closed pull requests: the ones that merged, how many the page listed,
// and when its last one changed. Null when the reply isn't a list of pull requests.
export function mergedPullsOf(repo: string, body: unknown): { readonly merged: ReadonlyArray<MergedPull>; readonly listed: number; readonly lastUpdated: string | null } | null {
  return Option.match(Schema.decodeUnknownOption(Pulls)(body), {
    onNone: () => null,
    onSome: (pulls) => ({
      merged: pulls.flatMap((pull) => (typeof pull.merged_at === "string" ? [{ ...listedOf(repo, pull), mergedAt: pull.merged_at }] : [])),
      listed: pulls.length,
      lastUpdated: pulls.at(-1)?.updated_at ?? null,
    }),
  });
}

// A pull request to review, open, merged or closed, or null when the reply isn't one or its commit
// IDs aren't commit IDs. Each caller says which states it reviews.
export function pullToReview(repo: string, body: unknown): PullToReview | null {
  const decoded = Schema.decodeUnknownOption(Pull)(body);
  if (Option.isNone(decoded)) return null;
  const pull = decoded.value;
  if (!COMMIT_ID.test(pull.head.sha) || !COMMIT_ID.test(pull.base.sha)) return null;
  return {
    state: pull.state === "open" ? "open" : typeof pull.merged_at === "string" ? "merged" : "closed",
    repo,
    number: pull.number,
    title: oneLine(pull.title, TITLE_CHARS),
    author: oneLine(pull.user?.login ?? "ghost", NAME_CHARS),
    branch: oneLine(pull.head.ref, NAME_CHARS),
    base: baseName(pull.base.ref),
    headSha: pull.head.sha,
    baseSha: pull.base.sha,
    draft: pull.draft ?? false,
    openedAt: pull.created_at,
    updatedAt: pull.updated_at,
    description: (pull.body ?? "").slice(0, DESCRIPTION_CHARS).toWellFormed(),
    additions: pull.additions,
    deletions: pull.deletions,
    changedFiles: pull.changed_files,
  };
}
