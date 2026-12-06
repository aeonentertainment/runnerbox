// The paths a unified diff names, read only from git's own header lines for each file: the ones
// before its first hunk. A hunk's lines are the pull request's own text, so a line in one that
// looks like a header names nothing.
//
// Lines are split on line feeds only. A carriage return, U+2028 or U+2029 inside an added line is
// part of that line's text, so nothing here uses a regular expression's multiline `^` or `$`,
// which would also match after them.

const PART = "diff --git ";

// Each file's part of a diff, from its `diff --git` line to the next, and any text before the first.
// A hunk's lines start with a space, `+`, `-` or `\`, so a part starts only at the start of the diff
// or right after a line feed.
export function fileParts(diff: string) {
  const starts = [0];
  for (let at = diff.indexOf(`\n${PART}`); at !== -1; at = diff.indexOf(`\n${PART}`, at + 1)) starts.push(at + 1);
  return starts.map((start, index) => diff.slice(start, starts[index + 1]));
}

// Where a part's first hunk starts, or -1 when it has none. Its `diff --git` line comes first, so a
// hunk can't start at 0.
export const firstHunk = (part: string) => {
  const at = part.indexOf("\n@@ ");
  return at === -1 ? -1 : at + 1;
};

const headerLines = (part: string) => {
  const hunks = firstHunk(part);
  return (hunks === -1 ? part : part.slice(0, hunks)).split("\n");
};

const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

// A path as git writes it: as it is, or, when it holds anything but printable ASCII, in double quotes
// with C escapes and each other byte in octal. Bytes that aren't UTF-8 decode to U+FFFD, so the
// directories around them still read as they are. Undefined for quoting git wouldn't write.
export function unquoted(written: string): string | undefined {
  if (!written.startsWith('"')) return written;
  if (written.length < 2 || !written.endsWith('"')) return undefined;
  const body = written.slice(1, -1);
  const bytes: number[] = [];
  for (let at = 0; at < body.length; ) {
    if (body[at] !== "\\") {
      const character = String.fromCodePoint(body.codePointAt(at) ?? 0);
      bytes.push(...new TextEncoder().encode(character));
      at += character.length;
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(at + 1, at + 4))?.[0];
    const escaped = octal === undefined ? ESCAPES[body[at + 1] ?? ""] : Number.parseInt(octal, 8);
    if (escaped === undefined) return undefined;
    bytes.push(escaped);
    at += octal === undefined ? 2 : 4;
  }
  return new TextDecoder("utf-8").decode(Uint8Array.from(bytes));
}

// The path on the first header line `line` matches, less its `a/` or `b/`. git ends a `---` or
// `+++` line with a tab when its path holds a space.
const named = (lines: ReadonlyArray<string>, line: RegExp, prefix: string) => {
  const written = lines.map((one) => line.exec(one)?.[1]).find((path) => path !== undefined)?.replace(/\t$/, "");
  const path = written === undefined ? undefined : unquoted(written);
  return path?.startsWith(prefix) ? path.slice(prefix.length) : undefined;
};

// The old and new path of one file's part. A file only renamed, or a binary one, has no `---` or
// `+++` line, and is named by its rename or copy lines, or by its `diff --git` line.
export function partPaths(part: string): { readonly from: string | undefined; readonly to: string | undefined } {
  if (!part.startsWith(PART)) return { from: undefined, to: undefined };
  const lines = headerLines(part);
  const first = lines[0] ?? "";
  const quotedSame = /^diff --git "a\/((?:[^"\\]|\\.)*)" "b\/\1"$/s.exec(first)?.[1];
  const same = /^diff --git a\/(.+) b\/\1$/s.exec(first)?.[1] ?? (quotedSame === undefined ? undefined : unquoted(`"${quotedSame}"`));
  const from = named(lines, /^--- (.+)$/s, "a/") ?? named(lines, /^(?:rename|copy) from (.+)$/s, "");
  const to = named(lines, /^\+\+\+ (.+)$/s, "b/") ?? named(lines, /^(?:rename|copy) to (.+)$/s, "");
  return { from: from ?? same, to: to ?? same };
}

// The path the reviewer is shown a file's part under: its new one, or for a deleted file its old one.
export const pathOf = (part: string) => {
  const { from, to } = partPaths(part);
  return to ?? from;
};

// The new path on a part's own `+++ b/` header line, as git wrote it, quoted or not.
export const plusPathOf = (part: string) => headerLines(part).find((line) => line.startsWith("+++ b/"))?.slice("+++ b/".length);

// Every path a diff changes, on either side, each once.
export const changedPaths = (diff: string) => [...new Set(fileParts(diff).flatMap((part) => Object.values(partPaths(part)).filter((path) => path !== undefined)))];
