import { listDirectory } from "./gitObjects.ts";
import { BRIEF_LIMITS, count, readTold } from "./toldFiles.ts";

// A repository's own review brief: the Markdown files in `.runnerbox/review/`, read in name order
// at the commit a pull request targets, never at its head, so a pull request can't rewrite what
// it's reviewed under. Bounded like every file a review is told (toldFiles.ts), so a brief can't
// crowd out the diff. A brief that can't be read never fails the review: it runs without one, and says so.

export const BRIEF_DIR = ".runnerbox/review";
// A name is put in the reviewer's prompt and kept with the review, so only plain ones are read.
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/;

export type BriefFile = { readonly name: string; readonly text: string };
// `cut` says, in the server's own words, what was cut or left out.
export type Brief = { readonly commit: string; readonly files: ReadonlyArray<BriefFile>; readonly cut: ReadonlyArray<string> };

// The review goes on without the brief at `commit`, for the reason given.
export const unreadBrief = (commit: string, why: string): Brief => ({ commit, files: [], cut: [`${why} The review ran without the repository's brief.`] });

// The brief at `commit` in the bare repository at `dir`, or null when it has no brief files.
export async function readBrief(dir: string, commit: string, signal?: AbortSignal): Promise<Brief | null> {
  const listed = await listDirectory(dir, commit, BRIEF_DIR, signal);
  if (!listed.ok) return unreadBrief(commit, "Couldn't list the brief's directory at the base commit.");
  const names = listed.value.filter((name) => name.endsWith(".md"));
  if (names.length === 0) return null;
  const plain = names.filter((name) => PLAIN_NAME.test(name)).toSorted();
  const unplain = names.length - plain.length;
  const read = await readTold(dir, commit, plain.map((name) => ({ name, path: `${BRIEF_DIR}/${name}` })), "the brief", BRIEF_LIMITS, signal);
  return {
    commit,
    files: read.files,
    cut: [...(unplain > 0 ? [`${count(unplain, "file was", "files were")} left out for a name other than letters, digits, dots, dashes and underscores.`] : []), ...read.cut],
  };
}
