import type { ReviewCoverage } from "@runnerbox/contracts";
import { fileParts, firstHunk, partPaths } from "../diffPaths.ts";
import { MAX_UNIT_LINES, UNIT_CONTEXT_LINES } from "./prompts.ts";

// The parts of a change a local review reads one at a time, and every other changed file with why
// it isn't read. A part is the lines a hunk touches at the head with UNIT_CONTEXT_LINES around
// them, hunks close together read as one. Paths are git's, unquoted, as the server reads them.

// `diff` is the file's header and only the hunks inside the part. `tooBig` when one hunk alone is
// past MAX_UNIT_LINES, which a model can't hold in view with what it calls.
export type Unit = { readonly path: string; readonly from: number; readonly to: number; readonly diff: string; readonly tooBig: boolean };
export type Unread = ReviewCoverage["files"][number];

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;

// What reviewableDiff left in place of a file it doesn't show.
const notShown = (part: string): Unread["why"] | null =>
  part.includes("\n(a lockfile or generated file, not shown)\n") ? "lockfile" : part.includes("\n(left out by the owner's ignore patterns, not shown)\n") ? "ignored" : null;

export function unitsOf(diff: string): { readonly units: ReadonlyArray<Unit>; readonly unread: ReadonlyArray<Unread> } {
  const units: Array<Unit> = [];
  const unread: Array<Unread> = [];
  for (const part of fileParts(diff)) {
    const { from: before, to: after } = partPaths(part);
    const path = after ?? before;
    if (path === undefined) continue;
    const hunkAt = firstHunk(part);
    const header = hunkAt === -1 ? part : part.slice(0, hunkAt);
    const skipped = notShown(part);
    if (skipped !== null) unread.push({ path, why: skipped });
    else if (/\ndeleted file mode /.test(header)) unread.push({ path, why: "deleted" });
    else if (/\nBinary files |\nGIT binary patch/.test(header)) unread.push({ path, why: "binary" });
    else if (hunkAt === -1) unread.push({ path, why: "unchanged" });
    else units.push(...partsOf(path, header, part.slice(hunkAt)));
  }
  return { units, unread };
}

function partsOf(path: string, header: string, body: string): ReadonlyArray<Unit> {
  // Each hunk with the head lines it covers. A hunk's lines can't start with "@@ ", so this splits only between hunks.
  const hunks = body.split(/\n(?=@@ )/).flatMap((text) => {
    const found = HUNK.exec(text);
    if (found === null) return [];
    const start = Number(found[1]);
    return [{ text: text.endsWith("\n") ? text : `${text}\n`, start, length: Number(found[2] ?? 1) }];
  });
  const spans: Array<{ from: number; to: number; tooBig: boolean; texts: Array<string> }> = [];
  for (const hunk of hunks) {
    const from = Math.max(1, hunk.start - UNIT_CONTEXT_LINES);
    const to = hunk.start + hunk.length + UNIT_CONTEXT_LINES;
    const tooBig = hunk.length > MAX_UNIT_LINES;
    const last = spans.at(-1);
    if (last !== undefined && !last.tooBig && !tooBig && from <= last.to && Math.max(to, last.to) - last.from < MAX_UNIT_LINES) {
      last.to = Math.max(to, last.to);
      last.texts.push(hunk.text);
    } else spans.push({ from, to, tooBig, texts: [hunk.text] });
  }
  return spans.map((span) => ({ path, from: span.from, to: span.to, tooBig: span.tooBig, diff: `${header}${span.texts.join("")}` }));
}
