import { filesAmong, readText } from "./gitObjects.ts";

// A repository's rules for the code a pull request changes: AGENTS.md and CLAUDE.md at the root and
// in each directory above a changed file, read at the commit the pull request targets, never at its
// head, so a pull request can't rewrite the rules it's judged by. Bounded like the brief
// (reviewBrief.ts), so rules can't crowd out the diff, and one that can't be read never fails the
// review: it runs without, and says so.

export const RULE_NAMES = ["AGENTS.md", "CLAUDE.md"] as const;
export const MAX_RULE_FILES = 8;
export const MAX_RULE_FILE_CHARS = 12_000;
export const MAX_RULE_CHARS = 32_000;
// A path is put in the reviewer's prompt and kept with the review, so only plain ones are read.
const PLAIN_PATH = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,99}\/){0,20}(?:AGENTS|CLAUDE)\.md$/;

export type RuleFile = { readonly path: string; readonly text: string };
// `cut` says, in the server's own words, what was cut or left out.
export type RuleFiles = { readonly commit: string; readonly files: ReadonlyArray<RuleFile>; readonly cut: ReadonlyArray<string> };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const chars = (n: number) => n.toLocaleString("en-US");

// Where rule files for `changed` could be, the root's first, then each directory's above its own.
export function ruleCandidates(changed: ReadonlyArray<string>) {
  const dirs = new Set([""]);
  for (const path of changed) {
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, index) => dirs.add(`${parts.slice(0, index + 1).join("/")}/`));
  }
  return [...dirs].toSorted((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b)).flatMap((dir) => RULE_NAMES.map((name) => `${dir}${name}`));
}

// The paths of the files a unified diff changes, on either side.
export function changedPaths(diff: string) {
  return [...new Set([...diff.matchAll(/^(?:\+\+\+ b|--- a)\/(.+)$/gm)].map((match) => match[1] ?? ""))].filter((path) => path !== "");
}

// The rule files for `changed` at `commit` in the bare repository at `dir`, or null when there are none.
export async function readRuleFiles(dir: string, commit: string, changed: ReadonlyArray<string>, signal?: AbortSignal): Promise<RuleFiles | null> {
  const listed = await filesAmong(dir, commit, ruleCandidates(changed), signal);
  if (!listed.ok) return unreadRuleFiles(commit, "Couldn't list the rule files at the base commit.");
  if (listed.value.length === 0) return null;
  const plain = listed.value.filter((path) => PLAIN_PATH.test(path));
  const cut: string[] = [];
  const unplain = listed.value.length - plain.length;
  if (unplain > 0) cut.push(`${count(unplain, "file was", "files were")} left out for a path other than letters, digits, dots, dashes and underscores.`);
  const beyond = plain.length - MAX_RULE_FILES;
  if (beyond > 0) cut.push(`${count(beyond, "file", "files")} past the first ${MAX_RULE_FILES} ${beyond === 1 ? "was" : "were"} left out.`);
  const files: RuleFile[] = [];
  let room = MAX_RULE_CHARS;
  for (const path of plain.slice(0, MAX_RULE_FILES)) {
    if (room === 0) {
      cut.push(`${path} was left out: the rules reached ${chars(MAX_RULE_CHARS)} characters.`);
      continue;
    }
    const read = await readText(dir, commit, path, MAX_RULE_FILE_CHARS, signal);
    if (!read.ok) {
      cut.push(`${path} was left out: it couldn't be read as text.`);
      continue;
    }
    if (read.value.cut) cut.push(`${path} was cut to ${chars(MAX_RULE_FILE_CHARS)} characters.`);
    const text = read.value.text.slice(0, room).toWellFormed();
    if (text.length < read.value.text.length) cut.push(`${path} was cut where the rules reached ${chars(MAX_RULE_CHARS)} characters.`);
    room -= text.length;
    if (text.trim() !== "") files.push({ path, text });
  }
  return { commit, files, cut };
}

// The review goes on without the rule files at `commit`, for the reason given.
export const unreadRuleFiles = (commit: string, why: string): RuleFiles => ({ commit, files: [], cut: [`${why} The review ran without the repository's rule files.`] });

// Words and digits only, so a rule quoted without its list marker, backticks or line break still matches.
const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Whether `rule` is quoted from the rule file at `path`: a rule finding stands only on a rule the
// server read at the base, never on one the reviewer made up or read at the head.
// A quote of fewer than three words would match almost any file.
export function quotes(files: ReadonlyArray<RuleFile>, path: string, rule: string) {
  const quoted = words(rule);
  return quoted.split(" ").length >= 3 && files.some((file) => file.path === path && words(file.text).includes(quoted));
}
