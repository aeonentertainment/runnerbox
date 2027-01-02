import type { ReviewIssueRelation } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { githubRequest } from "../../github/githubRequest.ts";
import { oneLine } from "../pullRequests.ts";
import { partOfIssues } from "./partOf.ts";

// The issues a review checks its pull request against: those GitHub says it closes, then those its
// description says it's part of (partOf.ts), at most three, each read now, so a later push reads
// them again. One GraphQL request under the owner's sign-in, with no redirect followed. Only an
// issue whose repository is the pull request's own, by GitHub's ID, is kept, so a transferred one,
// one in another repository, or a pull request's number is never read, and what's posted from a
// review never names what its readers can't already see. Reading issues needs the App's Issues:
// Read. Without it, or when GitHub doesn't answer, the review runs without them and says why; one
// that can't be read is named, and the rest are still read.

export const MAX_ISSUES = 3;
// How many of the issues GitHub says it closes are listed, before those in other repositories are left out.
const CLOSING_LISTED = 10;
const TITLE_CHARS = 200;
const TEXT_CHARS = 6_000;
const FIELDS = "number title state body repository { databaseId }";
// One for each number the description names, twice MAX_ISSUES, so numbers that turn out to be pull
// requests don't use up the places.
const ALIASES = ["i0", "i1", "i2", "i3", "i4", "i5"] as const;

// `cut` says how much of a longer text was kept, of how much, and `titleCut` whether the title was cut.
export type PullIssue = { readonly number: number; readonly relation: ReviewIssueRelation; readonly state: "open" | "closed"; readonly title: string; readonly titleCut: boolean; readonly text: string; readonly cut: { readonly kept: number; readonly of: number } | null };
export type PullIssues = { readonly issues: ReadonlyArray<PullIssue>; readonly problem: string | null };

export const ISSUES_FORBIDDEN = "Couldn't read this pull request's issues: the GitHub App isn't allowed to read issues here. The review ran without them.";
export const ISSUES_LIMITED = "Couldn't read this pull request's issues: GitHub's rate limit was reached. The review ran without them.";
export const ISSUES_UNANSWERED = "Couldn't read this pull request's issues: GitHub didn't answer. The review ran without them.";
const CLOSING_UNREAD = "Couldn't read which issues this pull request closes, so the review ran without them.";
const CLOSING_ONE_UNREAD = "Couldn't read an issue this pull request closes, so the review ran without it.";
const unreadOne = (number: number) => `Couldn't read #${number}, so the review ran without it.`;

const Issue = Schema.NullOr(Schema.Struct({ number: Schema.Int, title: Schema.String, state: Schema.String, body: Schema.String, repository: Schema.Struct({ databaseId: Schema.NullOr(Schema.Int) }) }));
type Issue = NonNullable<typeof Issue.Type>;
const Aliased = Schema.optionalKey(Issue);
const Reply = Schema.Struct({
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.NullOr(
          Schema.Struct({
            databaseId: Schema.NullOr(Schema.Int),
            pullRequest: Schema.NullOr(Schema.Struct({ closingIssuesReferences: Schema.NullOr(Schema.Struct({ nodes: Schema.NullOr(Schema.Array(Issue)) })) })),
            i0: Aliased,
            i1: Aliased,
            i2: Aliased,
            i3: Aliased,
            i4: Aliased,
            i5: Aliased,
          }),
        ),
      }),
    ),
  ),
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ type: Schema.optionalKey(Schema.String), path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Int]))) }))),
});
const decodeReply = Schema.decodeUnknownOption(Reply);

// The query names no text from the pull request: its numbers go in as variables.
const queryFor = (asked: number) => {
  const aliases = ALIASES.slice(0, asked);
  return `query($owner: String!, $name: String!, $number: Int!${aliases.map((alias) => `, $${alias}: Int!`).join("")}) { repository(owner: $owner, name: $name) { databaseId pullRequest(number: $number) { closingIssuesReferences(first: ${CLOSING_LISTED}) { nodes { ${FIELDS} } } }${aliases.map((alias) => ` ${alias}: issue(number: $${alias}) { ${FIELDS} }`).join("")} } }`;
};

// Cut on a whole character, so a pair of surrogates is never split.
const told = (issue: Issue, relation: ReviewIssueRelation): PullIssue => ({
  number: issue.number,
  relation,
  state: issue.state === "OPEN" ? "open" : "closed",
  title: oneLine(issue.title, TITLE_CHARS),
  titleCut: oneLine(issue.title, Number.POSITIVE_INFINITY).length > TITLE_CHARS,
  text: issue.body.slice(0, TEXT_CHARS).toWellFormed(),
  cut: issue.body.length > TEXT_CHARS ? { kept: TEXT_CHARS, of: issue.body.length } : null,
});

// `pull` as the review has it: its repository as `owner/name`, its number and its description.
export async function readPullIssues(apiBase: string, pull: { readonly repo: string; readonly number: number; readonly description: string }, token: string, signal?: AbortSignal): Promise<PullIssues> {
  const [owner = "", name = ""] = pull.repo.split("/");
  const partOf = partOfIssues(pull.description, pull.repo, pull.number, ALIASES.length);
  const variables = { owner, name, number: pull.number, ...Object.fromEntries(partOf.map((number, index) => [ALIASES[index], number])) };
  const reply = await githubRequest(apiBase, "POST", "graphql", token, { query: queryFor(partOf.length), variables }, signal);
  if (reply.kind === "error" && reply.limited === true) return { issues: [], problem: ISSUES_LIMITED };
  if (reply.kind === "error" && reply.status === 403) return { issues: [], problem: ISSUES_FORBIDDEN };
  const decoded = reply.kind === "ok" ? decodeReply(reply.body) : Option.none();
  if (Option.isNone(decoded)) return { issues: [], problem: ISSUES_UNANSWERED };
  const errors = decoded.value.errors ?? [];
  const typed = (type: string) => errors.some((error) => error.type === type);
  // Nothing read: an App without the permission is answered FORBIDDEN, and GraphQL's own limit RATE_LIMITED.
  const none = typed("FORBIDDEN") ? ISSUES_FORBIDDEN : typed("RATE_LIMITED") ? ISSUES_LIMITED : ISSUES_UNANSWERED;
  const repository = decoded.value.data?.repository;
  if (repository === undefined || repository === null || repository.databaseId === null) return { issues: [], problem: none };
  const own = (issue: Issue | null | undefined): issue is Issue => issue !== null && issue !== undefined && issue.repository.databaseId === repository.databaseId && issue.number !== pull.number;
  const issues: PullIssue[] = [];
  const add = (issue: Issue | null | undefined, relation: ReviewIssueRelation) => {
    if (own(issue) && issues.length < MAX_ISSUES && !issues.some((each) => each.number === issue.number)) issues.push(told(issue, relation));
  };
  const closing = repository.pullRequest?.closingIssuesReferences?.nodes;
  for (const issue of closing ?? []) add(issue, "closes");
  for (const [index, alias] of ALIASES.entries()) if (index < partOf.length) add(repository[alias], "part-of");
  // A FORBIDDEN on one reference is another repository's issue, unless nothing here could be read.
  if (issues.length === 0 && (typed("FORBIDDEN") || typed("RATE_LIMITED"))) return { issues: [], problem: none };
  const at = (error: (typeof errors)[number]) => error.path ?? [];
  const problems = [
    closing === null || closing === undefined ? CLOSING_UNREAD : null,
    errors.some((error) => at(error)[3] === "nodes" && error.type !== "FORBIDDEN") ? CLOSING_ONE_UNREAD : null,
    ...partOf.map((number, index) => (errors.some((error) => at(error)[1] === ALIASES[index] && error.type !== "NOT_FOUND") && !issues.some((each) => each.number === number) ? unreadOne(number) : null)),
  ].filter((problem) => problem !== null);
  return { issues, problem: problems.length === 0 ? null : problems.join(" ") };
}
