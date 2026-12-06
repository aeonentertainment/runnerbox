import { readText } from "./gitObjects.ts";

// Files a review is told as the repository's own words, the brief's and the rule files, read at one
// commit and bounded per file, in total and in count, so they can't crowd out the diff. `cut` says,
// in the server's own words, what was cut or left out.

export const MAX_TOLD_FILES = 8;
export const MAX_TOLD_FILE_CHARS = 12_000;
export const MAX_TOLD_CHARS = 32_000;

export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const chars = (n: number) => n.toLocaleString("en-US");

export type ToldFile = { readonly name: string; readonly text: string };

// `files` in order, each read at `path` and named `name` to the reviewer. `whole` is what they make
// up, as "the brief", for the words of what was cut.
export async function readTold(dir: string, commit: string, files: ReadonlyArray<{ readonly name: string; readonly path: string }>, whole: string, signal?: AbortSignal) {
  const cut: string[] = [];
  const beyond = files.length - MAX_TOLD_FILES;
  if (beyond > 0) cut.push(`${count(beyond, "file", "files")} past the first ${MAX_TOLD_FILES} ${beyond === 1 ? "was" : "were"} left out.`);
  const told: ToldFile[] = [];
  let room = MAX_TOLD_CHARS;
  for (const { name, path } of files.slice(0, MAX_TOLD_FILES)) {
    if (room === 0) {
      cut.push(`${name} was left out: ${whole} reached ${chars(MAX_TOLD_CHARS)} characters.`);
      continue;
    }
    const read = await readText(dir, commit, path, MAX_TOLD_FILE_CHARS, signal);
    if (!read.ok) {
      cut.push(`${name} was left out: it couldn't be read as text.`);
      continue;
    }
    if (read.value.cut) cut.push(`${name} was cut to ${chars(MAX_TOLD_FILE_CHARS)} characters.`);
    const text = read.value.text.slice(0, room).toWellFormed();
    if (text.length < read.value.text.length) cut.push(`${name} was cut where ${whole} reached ${chars(MAX_TOLD_CHARS)} characters.`);
    room -= text.length;
    if (text.trim() !== "") told.push({ name, text });
  }
  return { files: told, cut };
}
