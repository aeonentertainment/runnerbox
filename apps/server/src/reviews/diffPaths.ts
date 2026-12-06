// The paths a unified diff names, read only from git's own header lines for each file: the ones
// before its first hunk. A hunk's lines are the pull request's own text, so a line in one that
// looks like a header names nothing.

// Each file's part of a diff, from its `diff --git` line to the next. A hunk's line starts with a
// space, `+`, `-` or `\`, so none can start a part.
export const fileParts = (diff: string) => diff.split(/^(?=diff --git )/m);

const headerOf = (part: string) => {
  const hunks = part.search(/^@@ /m);
  return hunks === -1 ? part : part.slice(0, hunks);
};

const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

// A path as git writes it: as it is, or, when it holds anything but printable ASCII, in double quotes
// with C escapes and each other byte in octal. Undefined for one that doesn't decode to UTF-8.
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
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return undefined;
  }
}

// The path on the first header line `line` matches, less its `a/` or `b/`. git ends a `---` or
// `+++` line with a tab when its path holds a space.
const named = (header: string, line: RegExp, prefix: string) => {
  const written = line.exec(header)?.[1]?.replace(/\t$/, "");
  const path = written === undefined ? undefined : unquoted(written);
  return path?.startsWith(prefix) ? path.slice(prefix.length) : undefined;
};

// The old and new path of one file's part. A file only renamed, or a binary one, has no `---` or
// `+++` line, and is named by its rename or copy lines, or by its `diff --git` line.
export function partPaths(part: string): { readonly from: string | undefined; readonly to: string | undefined } {
  if (!part.startsWith("diff --git ")) return { from: undefined, to: undefined };
  const header = headerOf(part);
  const quotedSame = /^diff --git "a\/((?:[^"\\]|\\.)*)" "b\/\1"$/m.exec(header)?.[1];
  const same = /^diff --git a\/(.+) b\/\1$/m.exec(header)?.[1] ?? (quotedSame === undefined ? undefined : unquoted(`"${quotedSame}"`));
  const from = named(header, /^--- (.+)$/m, "a/") ?? named(header, /^(?:rename|copy) from (.+)$/m, "");
  const to = named(header, /^\+\+\+ (.+)$/m, "b/") ?? named(header, /^(?:rename|copy) to (.+)$/m, "");
  return { from: from ?? same, to: to ?? same };
}

// The path the reviewer is shown a file's part under: its new one, or for a deleted file its old one.
export const pathOf = (part: string) => {
  const { from, to } = partPaths(part);
  return to ?? from;
};

// Every path a diff changes, on either side, each once.
export const changedPaths = (diff: string) => [...new Set(fileParts(diff).flatMap((part) => Object.values(partPaths(part)).filter((path) => path !== undefined)))];
