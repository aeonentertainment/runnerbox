import { fileParts, firstHunk, partPaths } from "../diffPaths.ts";
import { MAX_UNIT_LINES, UNIT_CONTEXT_LINES } from "./prompts.ts";

// The parts of a change a local review reads one at a time: the lines each hunk touches at the head
// with UNIT_CONTEXT_LINES around them, hunks close together read as one. A file with nothing to
// read at the head, deleted, binary, only renamed, or a lockfile the diff doesn't show, has none.
// Paths are git's, unquoted, as the server reads them.

// `diff` is the file's header and only the hunks inside the part. `tooBig` when one hunk alone is
// past MAX_UNIT_LINES, which a model can't hold in view with what it calls.
export type Unit = { readonly path: string; readonly from: number; readonly to: number; readonly diff: string; readonly tooBig: boolean };

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;

export function unitsOf(diff: string): ReadonlyArray<Unit> {
  return fileParts(diff).flatMap((part) => {
    const { from, to } = partPaths(part);
    const path = to ?? from;
    const hunkAt = firstHunk(part);
    if (path === undefined || hunkAt === -1 || /\ndeleted file mode /.test(part.slice(0, hunkAt))) return [];
    return partsOf(path, part.slice(0, hunkAt), part.slice(hunkAt));
  });
}

// The paths the change renamed, old to new, so an earlier finding is looked for where its file went.
export const renamesOf = (diff: string) =>
  new Map(
    fileParts(diff).flatMap((part) => {
      const { from, to } = partPaths(part);
      return from !== undefined && to !== undefined && from !== to ? [[from, to] as const] : [];
    }),
  );

function partsOf(path: string, header: string, body: string): ReadonlyArray<Unit> {
  // Each hunk with the head lines it covers. A hunk's lines can't start with "@@ ", so this splits only between hunks.
  const hunks = body.split(/\n(?=@@ )/).flatMap((text) => {
    const found = HUNK.exec(text);
    return found === null ? [] : [{ text: text.endsWith("\n") ? text : `${text}\n`, start: Number(found[1]), length: Number(found[2] ?? 1) }];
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
