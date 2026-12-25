import { MAX_UNIT_LINES, UNIT_CONTEXT_LINES } from "./prompts.ts";

// The parts of a change a local review reads one at a time: for each file the change leaves, the
// lines each hunk touches at the head with UNIT_CONTEXT_LINES around them, hunks close together
// read as one. A file the change deletes has nothing to read at the head and isn't a part.

// `diff` is that file's own part of the diff. `tooBig` when one hunk alone is past MAX_UNIT_LINES,
// which a model can't hold in view with what it calls.
export type Unit = { readonly path: string; readonly from: number; readonly to: number; readonly diff: string; readonly tooBig: boolean };

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm;

export function unitsOf(diff: string): ReadonlyArray<Unit> {
  const files = diff.split(/^(?=diff --git )/m).filter((file) => file.startsWith("diff --git "));
  return files.flatMap((file) => {
    const path = /^\+\+\+ b\/(.+)$/m.exec(file)?.[1];
    if (path === undefined) return [];
    const spans: Array<{ from: number; to: number; tooBig: boolean }> = [];
    for (const hunk of file.matchAll(HUNK)) {
      const start = Number(hunk[1]);
      const length = Number(hunk[2] ?? 1);
      const from = Math.max(1, start - UNIT_CONTEXT_LINES);
      const to = start + length + UNIT_CONTEXT_LINES;
      const last = spans.at(-1);
      if (last !== undefined && !last.tooBig && from <= last.to && Math.max(to, last.to) - last.from < MAX_UNIT_LINES) last.to = Math.max(to, last.to);
      else spans.push({ from, to, tooBig: to - from > MAX_UNIT_LINES + 2 * UNIT_CONTEXT_LINES });
    }
    return spans.map((span) => ({ path, ...span, diff: file }));
  });
}
