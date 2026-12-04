import { listDirectory, readText } from "./gitObjects.ts";

// A repository's own review brief: the Markdown files in `.runnerbox/review/`, read in name order
// at the commit a pull request targets, never at its head, so a pull request can't rewrite what
// it's reviewed under. Bounded per file, in total and in count, so a brief can't crowd out the diff.
// A brief that can't be read never fails the review: it runs without one, and says so.

export const BRIEF_DIR = ".runnerbox/review";
export const MAX_BRIEF_FILES = 8;
export const MAX_BRIEF_FILE_CHARS = 12_000;
export const MAX_BRIEF_CHARS = 32_000;
// A name is put in the reviewer's prompt and kept with the review, so only plain ones are read.
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/;

export type BriefFile = { readonly name: string; readonly text: string };
// `cut` says, in the server's own words, what was cut or left out.
export type Brief = { readonly commit: string; readonly files: ReadonlyArray<BriefFile>; readonly cut: ReadonlyArray<string> };

// The review goes on without the brief at `commit`, for the reason given.
export const unreadBrief = (commit: string, why: string): Brief => ({ commit, files: [], cut: [`${why} The review ran without the repository's brief.`] });

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const chars = (n: number) => n.toLocaleString("en-US");

// The brief at `commit` in the bare repository at `dir`, or null when it has no brief files.
export async function readBrief(dir: string, commit: string, signal?: AbortSignal): Promise<Brief | null> {
  const listed = await listDirectory(dir, commit, BRIEF_DIR, signal);
  if (!listed.ok) return unreadBrief(commit, "Couldn't list the brief's directory at the base commit.");
  const names = listed.value.filter((name) => name.endsWith(".md"));
  if (names.length === 0) return null;
  const plain = names.filter((name) => PLAIN_NAME.test(name)).toSorted();
  const cut: string[] = [];
  const unplain = names.length - plain.length;
  if (unplain > 0) cut.push(`${count(unplain, "file was", "files were")} left out for a name other than letters, digits, dots, dashes and underscores.`);
  const beyond = plain.length - MAX_BRIEF_FILES;
  if (beyond > 0) cut.push(`${count(beyond, "file", "files")} past the first ${MAX_BRIEF_FILES} ${beyond === 1 ? "was" : "were"} left out.`);
  const files: BriefFile[] = [];
  let room = MAX_BRIEF_CHARS;
  for (const name of plain.slice(0, MAX_BRIEF_FILES)) {
    if (room === 0) {
      cut.push(`${name} was left out: the brief reached ${chars(MAX_BRIEF_CHARS)} characters.`);
      continue;
    }
    const read = await readText(dir, commit, `${BRIEF_DIR}/${name}`, MAX_BRIEF_FILE_CHARS, signal);
    if (!read.ok) {
      cut.push(`${name} was left out: it couldn't be read as text.`);
      continue;
    }
    if (read.value.cut) cut.push(`${name} was cut to ${chars(MAX_BRIEF_FILE_CHARS)} characters.`);
    const text = read.value.text.slice(0, room).toWellFormed();
    if (text.length < read.value.text.length) cut.push(`${name} was cut where the brief reached ${chars(MAX_BRIEF_CHARS)} characters.`);
    room -= text.length;
    if (text.trim() !== "") files.push({ name, text });
  }
  return { commit, files, cut };
}
