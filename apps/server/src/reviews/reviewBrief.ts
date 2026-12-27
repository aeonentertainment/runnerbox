import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { parse } from "yaml";
import { listDirectory, readText } from "./gitObjects.ts";
import { matchesAny } from "./pathPatterns.ts";
import { BRIEF_LIMITS, count, readTold } from "./toldFiles.ts";

// A repository's own review brief: the Markdown files in `.runnerbox/review/`, read in name order
// at the commit a pull request targets, never at its head, so a pull request can't rewrite what
// it's reviewed under. Bounded like every file a review is told (toldFiles.ts), so a brief can't
// crowd out the diff. A brief that can't be read never fails the review: it runs without one, and says so.
// A file can say which changes it's for, in front matter: `paths:` and `exclude:`, each a pattern
// or a list of them, in the syntax of the owner's "Ignore files". It goes to a review only when a
// changed file matches `paths` (any, without it) and not `exclude`. One that doesn't apply isn't
// read or counted toward the files a review is told, and the review names it.

export const BRIEF_DIR = ".runnerbox/review";
// A name is put in the reviewer's prompt and kept with the review, so only plain ones are read.
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/;
// The files whose front matter is looked at, and how much of each: past either, what's left is
// read as a file without it.
const MAX_LOOKED_AT = 64;
const FRONT_MATTER_CHARS = 4_000;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const Patterns = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
// Any other key, such as a mistyped `path`, makes it front matter that can't be read, rather than
// a file that quietly goes to every review.
const FrontMatter = Schema.Struct({ paths: Schema.optionalKey(Patterns), exclude: Schema.optionalKey(Patterns) });
const decodeFrontMatter = Schema.decodeUnknownOption(FrontMatter, { onExcessProperty: "error" });

export type BriefFile = { readonly name: string; readonly text: string };
// `cut` says, in the server's own words, what was cut or left out; `skipped` names the files whose
// front matter matched none of the change.
export type Brief = { readonly commit: string; readonly files: ReadonlyArray<BriefFile>; readonly cut: ReadonlyArray<string>; readonly skipped: ReadonlyArray<string> };

// The review goes on without the brief at `commit`, for the reason given.
export const unreadBrief = (commit: string, why: string): Brief => ({ commit, files: [], cut: [`${why} The review ran without the repository's brief.`], skipped: [] });

const listOf = (patterns: string | ReadonlyArray<string> | undefined) => (patterns === undefined ? [] : typeof patterns === "string" ? [patterns] : patterns);

// Whether a file with `text` goes to a review of `changed`: "all" without front matter, "unread"
// when it has front matter that can't be read, which then goes to every review too.
export function appliesTo(text: string, changed: ReadonlyArray<string>): "all" | "unread" | boolean {
  if (!/^---\r?\n/.test(text)) return "all";
  const found = FRONT_MATTER.exec(text);
  if (found === null) return "unread";
  let raw: unknown;
  try {
    raw = parse(found[1] ?? "") ?? {};
  } catch {
    return "unread";
  }
  const decoded = decodeFrontMatter(raw);
  if (Option.isNone(decoded)) return "unread";
  const paths = listOf(decoded.value.paths);
  const exclude = matchesAny(listOf(decoded.value.exclude));
  const included = paths.length === 0 ? () => true : matchesAny(paths);
  return changed.some((path) => included(path) && !exclude(path));
}

// What the reviewer is told of a file: its text without front matter it could read.
const withoutFrontMatter = (text: string) => text.replace(FRONT_MATTER, "");

// The brief at `commit` in the bare repository at `dir` for a change to `changed`, or null when it
// has no brief files.
export async function readBrief(dir: string, commit: string, changed: ReadonlyArray<string>, signal?: AbortSignal): Promise<Brief | null> {
  const listed = await listDirectory(dir, commit, BRIEF_DIR, signal);
  if (!listed.ok) return unreadBrief(commit, "Couldn't list the brief's directory at the base commit.");
  const names = listed.value.filter((name) => name.endsWith(".md"));
  if (names.length === 0) return null;
  const plain = names.filter((name) => PLAIN_NAME.test(name)).toSorted();
  const unplain = names.length - plain.length;
  const cut: string[] = [];
  if (unplain > 0) cut.push(`${count(unplain, "file was", "files were")} left out for a name other than letters, digits, dots, dashes and underscores.`);
  const looked = plain.slice(0, MAX_LOOKED_AT);
  if (plain.length > looked.length) cut.push(`${count(plain.length - looked.length, "file", "files")} past the first ${MAX_LOOKED_AT} ${plain.length - looked.length === 1 ? "was" : "were"} left out.`);
  const applying: string[] = [];
  const skipped: string[] = [];
  const unread = new Set<string>();
  for (const name of looked) {
    const head = await readText(dir, commit, `${BRIEF_DIR}/${name}`, FRONT_MATTER_CHARS, signal);
    // One that can't be read is left to readTold, which says so.
    const applies = head.ok ? appliesTo(head.value.text, changed) : "all";
    if (applies === false) skipped.push(name);
    else applying.push(name);
    if (applies === "unread") unread.add(name);
  }
  for (const name of unread) cut.push(`${name}'s front matter couldn't be read, so it was used for every review.`);
  const read = await readTold(dir, commit, applying.map((name) => ({ name, path: `${BRIEF_DIR}/${name}` })), "the brief", BRIEF_LIMITS, signal);
  const files = read.files.map((file) => (unread.has(file.name) ? file : { ...file, text: withoutFrontMatter(file.text) })).filter((file) => file.text.trim() !== "");
  return { commit, files, cut: [...cut, ...read.cut], skipped };
}
