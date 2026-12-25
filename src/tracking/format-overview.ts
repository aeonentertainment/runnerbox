import { charWidth, displayWidth, fitColumn } from "./display-width.ts";
import { stripControlCharacters } from "./format-report.ts";
import type { Overview, Sentence } from "./report-overview.ts";

// The report's verdict and table fit this many columns, a narrow terminal's width.
const WIDTH = 100;
// The runner column gives way to the job's name past this.
const RUNNER_WIDTH = 16;
const JOB_MIN_WIDTH = 24;
// Neither name column goes narrower than this, whatever the numbers need.
const NAME_MIN_WIDTH = 8;

const pad = (text: string, width: number, right: boolean) => {
  const gap = " ".repeat(Math.max(0, width - displayWidth(text)));
  return right ? `${gap}${text}` : `${text}${gap}`;
};

// The verdict, then the jobs that used the most runner time, within 100 columns. `color` sets names
// in bold and the header and footer dim; the caller decides, from a terminal and NO_COLOR.
export function formatOverview({ sentences, header, rows, footer }: Overview, { color }: { color: boolean }) {
  const dim = (text: string) => (color ? `\x1b[2m${text}\x1b[22m` : text);
  const bold = (text: string) => (color ? `\x1b[1m${text}\x1b[22m` : text);
  if (rows.length === 0) return sentences.map((sentence) => wrap(sentence, bold)).join("\n");

  const cells = rows.map((row) => row.map(stripControlCharacters));
  const runnerColumn = header[1] === "runner";
  const firstNumber = runnerColumn ? 2 : 1;
  const column = (index: number) => cells.map((row) => row[index]!);
  // A header wider than its column's values takes two lines, as "passed" over "on retry".
  const headings = header.map((word, index) => twoLines(word, Math.max(0, ...column(index).map(displayWidth))));
  const widths = header.map((_, index) => {
    const widest = Math.max(...headings[index]!.map(displayWidth), ...column(index).map(displayWidth));
    return index === 1 && runnerColumn ? Math.min(widest, RUNNER_WIDTH) : widest;
  });
  // Past 100 columns the job's name gives way down to its minimum, then the runner's, then the job's further.
  let over = widths.reduce((sum, width) => sum + width, 0) + 2 * (widths.length - 1) - WIDTH;
  const shrink = (index: number, floor: number) => {
    const cut = Math.max(0, Math.min(over, widths[index]! - floor));
    widths[index]! -= cut;
    over -= cut;
  };
  shrink(0, JOB_MIN_WIDTH);
  if (runnerColumn) shrink(1, NAME_MIN_WIDTH);
  shrink(0, NAME_MIN_WIDTH);

  // Names are fitted a column at a time, so two cut alike can be told apart.
  const fitted = header.map((_, index) => (index < firstNumber ? fitColumn(column(index), widths[index]!) : column(index)));
  const line = (row: readonly string[]) => row.map((cell, index) => pad(cell, widths[index]!, index >= firstNumber)).join("  ").trimEnd();
  const headerLines = headings.some((lines) => lines.length > 1) ? [headings.map((lines) => (lines.length > 1 ? lines[0]! : "")), headings.map((lines) => lines.at(-1)!)] : [header];

  return [
    ...sentences.map((sentence) => wrap(sentence, bold)),
    ...(sentences.length > 0 ? [""] : []),
    ...headerLines.map((row) => dim(line(row))),
    ...cells.map((row, index) => line(row.map((cell, column) => fitted[column]![index] ?? cell))),
    ...(footer === null ? [] : [dim(footer)]),
  ].join("\n");
}

// Breaks a sentence at spaces to fit the width, with its names passed through `name`.
function wrap(sentence: Sentence, name: (text: string) => string) {
  const chars = sentence.flatMap((part) =>
    [...stripControlCharacters(typeof part === "string" ? part : part.name)].map((char) => ({ char, isName: typeof part !== "string" })),
  );
  const lines: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = start;
    let used = 0;
    let space = -1;
    while (end < chars.length && used + charWidth(chars[end]!.char) <= WIDTH) {
      if (chars[end]!.char === " " && !insideDuration(chars, end)) space = end;
      used += charWidth(chars[end++]!.char);
    }
    if (end < chars.length && space > start) end = space;
    // Each run of name or not-name characters is styled as one piece.
    let text = "";
    for (let at = start; at < end; ) {
      let next = at;
      while (next < end && chars[next]!.isName === chars[at]!.isName) next++;
      const piece = chars.slice(at, next).map(({ char }) => char).join("");
      text += chars[at]!.isName ? name(piece) : piece;
      at = next;
    }
    lines.push(text);
    start = chars[end]?.char === " " ? end + 1 : end;
  }
  return lines.join("\n");
}

// A space inside a duration, as in "1m 12s" or "2h 05m", which a line shouldn't break at.
function insideDuration(chars: readonly { char: string }[], at: number) {
  const before = chars.slice(Math.max(0, at - 2), at).map(({ char }) => char).join("");
  return /\d[hm]$/.test(before) && /\d/.test(chars[at + 1]?.char ?? "");
}

// A header split at the space that makes it narrowest, when that's still at least as wide as its
// column's values. Otherwise one line.
function twoLines(word: string, valueWidth: number): string[] {
  const splits = [...word.matchAll(/ /g)].map(({ index }) => [word.slice(0, index), word.slice(index + 1)]);
  const narrowest = splits.toSorted((a, b) => Math.max(a[0]!.length, a[1]!.length) - Math.max(b[0]!.length, b[1]!.length))[0];
  return narrowest && word.length > valueWidth ? narrowest : [word];
}
