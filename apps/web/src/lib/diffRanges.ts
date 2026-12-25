// The head lines a unified diff shows, by file: each hunk's range on the new side, from its
// `+++ b/path` and `@@ -a,b +c,d @@` lines. A finding on a line in one of them is drawn at that line;
// any other, or one in a file the diff doesn't hold, is told on its own. Read without the diff
// library, so where each finding goes is known before the diff has loaded.
export function diffRanges(diff: string) {
  const files = new Map<string, Array<readonly [number, number]>>();
  let current: Array<readonly [number, number]> | null = null;
  for (const line of diff.split("\n")) {
    const file = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (file) {
      current = file[1] === "/dev/null" ? null : [];
      if (current) files.set(file[1]!, current);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) current.push([Number(hunk[1]), Number(hunk[1]) + Number(hunk[2] ?? "1")]);
  }
  return files;
}

// Whether `line` of `path` is one the diff shows.
export const showsLine = (ranges: ReturnType<typeof diffRanges>, path: string, line: number) => (ranges.get(path) ?? []).some(([from, to]) => line >= from && line < to);
