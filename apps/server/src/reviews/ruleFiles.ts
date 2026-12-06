import { entriesAmong } from "./gitObjects.ts";
import { count, readTold } from "./toldFiles.ts";

// A repository's rules for the code a pull request changes: AGENTS.md and CLAUDE.md at the root and
// in each directory above a changed file, read at the commit the pull request targets, never at its
// head, so a pull request can't rewrite the rules it's judged by. Bounded like every file a review
// is told (toldFiles.ts), and searched for in a bounded number of directories, so what git is asked
// stays small whatever the diff names. Rule files that can't be read never fail the review: it runs
// without them, and says so.

export const RULE_NAMES = ["AGENTS.md", "CLAUDE.md"] as const;
export const MAX_RULE_DIRS = 64;
// A path is put in the reviewer's prompt and kept with the review, so only plain directories are
// searched: at most 20 deep, each name letters, digits, dots, dashes and underscores, not starting
// with a dot or a dash, so never `.`, `..` or empty.
const PLAIN_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const MAX_DEPTH = 20;

export type RuleFile = { readonly path: string; readonly text: string };
// `cut` says, in the server's own words, what was cut or left out.
export type RuleFiles = { readonly commit: string; readonly files: ReadonlyArray<RuleFile>; readonly cut: ReadonlyArray<string> };

// The directories whose rule files cover `changed`, the root first and then the shallowest, and what
// wasn't searched. A changed file under a directory that isn't plain is covered by the plain ones above it.
export function ruleDirectories(changed: ReadonlyArray<string>) {
  const dirs = new Set([""]);
  let unplain = 0;
  for (const path of changed) {
    const parts = path.split("/").slice(0, -1);
    let dir = "";
    for (const [depth, part] of parts.entries()) {
      if (depth === MAX_DEPTH || !PLAIN_PART.test(part)) {
        unplain += 1;
        break;
      }
      dir += `${part}/`;
      dirs.add(dir);
    }
  }
  const sorted = [...dirs].toSorted((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  const cut: string[] = [];
  if (unplain > 0) cut.push(`${count(unplain, "changed file is", "changed files are")} under a directory deeper than ${MAX_DEPTH} or named with more than letters, digits, dots, dashes and underscores, which wasn't searched for rule files.`);
  const beyond = sorted.length - MAX_RULE_DIRS;
  if (beyond > 0) cut.push(`${count(beyond, "directory", "directories")} past the first ${MAX_RULE_DIRS} ${beyond === 1 ? "wasn't" : "weren't"} searched for rule files.`);
  return { dirs: sorted.slice(0, MAX_RULE_DIRS), cut };
}

// The rule files for `changed` at `commit` in the bare repository at `dir`, or null when there are
// none and nothing was left out.
export async function readRuleFiles(dir: string, commit: string, changed: ReadonlyArray<string>, signal?: AbortSignal): Promise<RuleFiles | null> {
  const searched = ruleDirectories(changed);
  const listed = await entriesAmong(dir, commit, searched.dirs.flatMap((at) => RULE_NAMES.map((name) => `${at}${name}`)), signal);
  if (!listed.ok) return unreadRuleFiles(commit, "Couldn't list the rule files at the base commit.");
  const unfiled = listed.value.filter((entry) => !entry.file).map(({ path }) => `${path} was left out: it's a link, a directory or a submodule, not a file.`);
  const files = listed.value.filter((entry) => entry.file).map(({ path }) => ({ name: path, path }));
  const cut = [...searched.cut, ...unfiled];
  if (files.length === 0 && cut.length === 0) return null;
  const read = await readTold(dir, commit, files, "the rules", signal);
  return { commit, files: read.files.map(({ name, text }) => ({ path: name, text })), cut: [...cut, ...read.cut] };
}

// The review goes on without the rule files at `commit`, for the reason given.
export const unreadRuleFiles = (commit: string, why: string): RuleFiles => ({ commit, files: [], cut: [`${why} The review ran without the repository's rule files.`] });
