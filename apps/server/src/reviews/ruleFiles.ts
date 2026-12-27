import { entriesNamed, MAX_NAMED_BYTES } from "./gitObjects.ts";
import { RULE_LIMITS, readTold } from "./toldFiles.ts";

// A repository's rules for the code a pull request changes: AGENTS.md and CLAUDE.md at the root and
// in each directory above a changed file, read at the commit the pull request targets, never at its
// head, so a pull request can't rewrite the rules it's judged by. The candidates are the rule files
// the base holds, so a pull request can't add one, or add directories that crowd one out; the
// changed paths only choose among them. Bounded like every file a review is told (toldFiles.ts).
// Rule files that can't be read never fail the review: it runs without them, and says so.

export const RULE_NAMES = ["AGENTS.md", "CLAUDE.md"] as const;

export type RuleFile = { readonly path: string; readonly text: string };
// `cut` says, in the server's own words, what was cut or left out.
export type RuleFiles = { readonly commit: string; readonly files: ReadonlyArray<RuleFile>; readonly cut: ReadonlyArray<string> };

// Whether a rule file at `path` covers a change to `changed`: it's at the root, or in a directory above it.
const covers = (path: string, changed: string) => changed.startsWith(path.slice(0, path.lastIndexOf("/") + 1));
const depth = (path: string) => path.split("/").length;

// The rule files for `changed` at `commit` in the bare repository at `dir`, the root's first, then
// the shallowest, or null when there are none and nothing was left out.
export async function readRuleFiles(dir: string, commit: string, changed: ReadonlyArray<string>, signal?: AbortSignal): Promise<RuleFiles | null> {
  const listed = await entriesNamed(dir, commit, RULE_NAMES, signal);
  if (!listed.ok) return unreadRuleFiles(commit, "Couldn't list the rule files at the base commit.");
  const covering = listed.value.entries
    .filter(({ path }) => path.split("/").every((part) => part !== "" && part !== "." && part !== "..") && changed.some((one) => covers(path, one)))
    .toSorted((a, b) => depth(a.path) - depth(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const cut = [
    ...(listed.value.cut ? [`The list of rule files at the base commit passed ${MAX_NAMED_BYTES / 1024 / 1024} MiB, so the rule files after it weren't searched.`] : []),
    ...covering.filter((entry) => !entry.file).map(({ path }) => `${path} was left out: it's a link or a submodule, not a file.`),
  ];
  const files = covering.filter((entry) => entry.file).map(({ path }) => ({ name: path, path }));
  if (files.length === 0 && cut.length === 0) return null;
  const read = await readTold(dir, commit, files, "the rules", RULE_LIMITS, signal);
  return { commit, files: read.files.map(({ name, text }) => ({ path: name, text })), cut: [...cut, ...read.cut] };
}

// The review goes on without the rule files at `commit`, for the reason given.
export const unreadRuleFiles = (commit: string, why: string): RuleFiles => ({ commit, files: [], cut: [`${why} The review ran without the repository's rule files.`] });
