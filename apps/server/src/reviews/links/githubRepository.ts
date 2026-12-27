import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { githubRequest } from "../../github/githubRequest.ts";
import type { Visibility } from "./linkRule.ts";

// GitHub's replies are outside input: only these fields are read.
const decodeRepository = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.Int, full_name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)), visibility: Schema.Literals(["public", "private", "internal"]), default_branch: Schema.String }),
);
const decodeCommit = Schema.decodeUnknownOption(Schema.Struct({ sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)) }));

export type Repository = { readonly id: number; readonly fullName: string; readonly visibility: Visibility; readonly defaultBranch: string };
// `unanswered` when GitHub gave no answer, as against one that refuses: worth asking again later.
export type Looked<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly why: string; readonly unanswered?: true };

// A repository as the sign-in's token sees it, by name or by GitHub's numeric ID, which follows it
// through a rename or a move. One the token can't read reads as not found, as GitHub answers.
export async function lookUpRepository(apiBase: string, token: string, which: { readonly name: string } | { readonly id: number }, signal?: AbortSignal): Promise<Looked<Repository>> {
  const reply = await githubRequest(apiBase, "GET", "name" in which ? `repos/${which.name}` : `repositories/${which.id}`, token, undefined, signal);
  if (reply.kind === "refused") return { ok: false, why: "GitHub has no repository there that the server's sign-in can read" };
  if (reply.kind !== "ok") return { ok: false, why: "GitHub couldn't be asked about it", unanswered: true };
  return Option.match(decodeRepository(reply.body), {
    onNone: () => ({ ok: false, why: "GitHub's answer about it wasn't what was expected" }),
    onSome: (found) => ({ ok: true, value: { id: found.id, fullName: found.full_name, visibility: found.visibility, defaultBranch: found.default_branch } }),
  });
}

// The commit at the head of a repository's default branch.
export async function headOf(apiBase: string, token: string, repository: Repository, signal?: AbortSignal): Promise<Looked<string>> {
  const reply = await githubRequest(apiBase, "GET", `repos/${repository.fullName}/commits/${encodeURIComponent(repository.defaultBranch)}`, token, undefined, signal);
  if (reply.kind !== "ok") return { ok: false, why: "GitHub couldn't say what its default branch points at" };
  return Option.match(decodeCommit(reply.body), { onNone: () => ({ ok: false, why: "GitHub's answer about its default branch wasn't what was expected" }), onSome: ({ sha }) => ({ ok: true, value: sha }) });
}
