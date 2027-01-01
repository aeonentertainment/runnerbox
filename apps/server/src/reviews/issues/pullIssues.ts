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
// Read. Without it, or when GitHub doesn't answer, the review runs without them and says why.

export const MAX_ISSUES = 3;
// How many of the issues GitHub says it closes are listed, before those in other repositories are left out.
const CLOSING_LISTED = 10;
const TITLE_CHARS = 200;
const TEXT_CHARS = 6_000;
const FIELDS = "number title state body repository { databaseId }";
// One for each issue the description may name, MAX_ISSUES of them.
const ALIASES = ["i0", "i1", "i2"] as const;

// `cut` says how much of a longer text was kept, of how much.
export type PullIssue = { readonly number: number; readonly relation: ReviewIssueRelation; readonly state: "open" | "closed"; readonly title: string; readonly text: string; readonly cut: { readonly kept: number; readonly of: number } | null };
export type PullIssues = { readonly issues: ReadonlyArray<PullIssue>; readonly problem: string | null };

export const ISSUES_FORBIDDEN = "Couldn't read this pull request's issues: the GitHub App isn't allowed to read issues here. The review ran without them.";
export const ISSUES_UNANSWERED = "Couldn't read this pull request's issues: GitHub didn't answer. The review ran without them.";

const Issue = Schema.NullOr(Schema.Struct({ number: Schema.Int, title: Schema.String, state: Schema.String, body: Schema.String, repository: Schema.Struct({ databaseId: Schema.NullOr(Schema.Int) }) }));
const Reply = Schema.Struct({
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.NullOr(
          Schema.Struct({
            databaseId: Schema.NullOr(Schema.Int),
            pullRequest: Schema.NullOr(Schema.Struct({ closingIssuesReferences: Schema.NullOr(Schema.Struct({ nodes: Schema.NullOr(Schema.Array(Issue)) })) })),
            i0: Schema.optionalKey(Issue),
            i1: Schema.optionalKey(Issue),
            i2: Schema.optionalKey(Issue),
          }),
        ),
      }),
    ),
  ),
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ type: Schema.optionalKey(Schema.String) }))),
});
const decodeReply = Schema.decodeUnknownOption(Reply);

// The query names no text from the pull request: its numbers go in as variables.
const queryFor = (asked: number) => {
  const aliases = ALIASES.slice(0, asked);
  return `query($owner: String!, $name: String!, $number: Int!${aliases.map((alias) => `, $${alias}: Int!`).join("")}) { repository(owner: $owner, name: $name) { databaseId pullRequest(number: $number) { closingIssuesReferences(first: ${CLOSING_LISTED}) { nodes { ${FIELDS} } } }${aliases.map((alias) => ` ${alias}: issue(number: $${alias}) { ${FIELDS} }`).join("")} } }`;
};

const told = (issue: NonNullable<typeof Issue.Type>, relation: ReviewIssueRelation): PullIssue => ({
  number: issue.number,
  relation,
  state: issue.state === "OPEN" ? "open" : "closed",
  title: oneLine(issue.title, TITLE_CHARS),
  text: issue.body.slice(0, TEXT_CHARS),
  cut: issue.body.length > TEXT_CHARS ? { kept: TEXT_CHARS, of: issue.body.length } : null,
});

// `pull` as the review has it: its repository as `owner/name`, its number and its description.
export async function readPullIssues(apiBase: string, pull: { readonly repo: string; readonly number: number; readonly description: string }, token: string, signal?: AbortSignal): Promise<PullIssues> {
  const [owner = "", name = ""] = pull.repo.split("/");
  const partOf = partOfIssues(pull.description, pull.repo, pull.number, MAX_ISSUES);
  const variables = { owner, name, number: pull.number, ...Object.fromEntries(partOf.map((number, index) => [ALIASES[index], number])) };
  const reply = await githubRequest(apiBase, "POST", "graphql", token, { query: queryFor(partOf.length), variables }, signal);
  if (reply.kind === "error" && reply.status === 403) return { issues: [], problem: ISSUES_FORBIDDEN };
  const decoded = reply.kind === "ok" ? decodeReply(reply.body) : Option.none();
  if (Option.isNone(decoded)) return { issues: [], problem: ISSUES_UNANSWERED };
  // GitHub answers an App without the permission with what it may read and a FORBIDDEN error for the rest.
  if (decoded.value.errors?.some((error) => error.type === "FORBIDDEN")) return { issues: [], problem: ISSUES_FORBIDDEN };
  const repository = decoded.value.data?.repository;
  const closing = repository?.pullRequest?.closingIssuesReferences?.nodes;
  if (repository === undefined || repository === null || repository.databaseId === null || closing === null || closing === undefined) return { issues: [], problem: ISSUES_UNANSWERED };
  const own = (issue: typeof Issue.Type | undefined): issue is NonNullable<typeof Issue.Type> => issue !== null && issue !== undefined && issue.repository.databaseId === repository.databaseId && issue.number !== pull.number;
  const issues: PullIssue[] = [];
  const add = (issue: typeof Issue.Type | undefined, relation: ReviewIssueRelation) => {
    if (own(issue) && issues.length < MAX_ISSUES && !issues.some((each) => each.number === issue.number)) issues.push(told(issue, relation));
  };
  for (const issue of closing) add(issue, "closes");
  for (const alias of ALIASES) add(repository[alias], "part-of");
  return { issues, problem: null };
}
