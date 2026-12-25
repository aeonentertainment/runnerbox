import type { JobSummary, StepComparison } from "./report.ts";
import type { Overview, Sentence } from "./report-overview.ts";

// The report's verdict and table fit this many columns, a narrow terminal's width.
const WIDTH = 100;
// The runner column gives way to the job's name past this.
const RUNNER_WIDTH = 24;
const JOB_MIN_WIDTH = 16;

export function formatDuration(ms: number | null) {
  if (ms === null) return "-";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

// Job names come from workflow files, so they can hold terminal escape sequences.
export function stripControlCharacters(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, "");
}

function table(rows: readonly (readonly string[])[]) {
  const clean = rows.map((row) => row.map(stripControlCharacters));
  const widths = clean[0]!.map((_, column) => Math.max(...clean.map((row) => row[column]!.length)));
  return clean
    .map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd())
    .join("\n");
}

const mib = (value: number | null) => (value === null ? "-" : `${value} MiB`);

// Machine columns appear only when some job had samples, so a report without them stays narrow.
export function formatSummary(summaries: readonly JobSummary[]) {
  const machine = summaries.some((row) => row.vmLowP50MiB !== null || row.hostLowP50MiB !== null);
  const machineHeader = machine ? ["VM LOW P50", "HOST LOW P50", "VM SWAP P90"] : [];
  return table([
    ["WORKFLOW", "JOB", "RUNNER", "RAN", "FAILED", "PASSED ON RETRY", "NO RUNNER", "P50", "P90", "QUEUE P50", "QUEUE P90", "WAITING", "TOTAL", ...machineHeader],
    ...summaries.map((row) => [
      row.workflow ?? "-",
      row.job,
      row.runnerType,
      String(row.ran),
      String(row.failed),
      String(row.passedOnRetry),
      String(row.noRunner),
      formatDuration(row.p50Ms),
      formatDuration(row.p90Ms),
      formatDuration(row.queueP50Ms),
      formatDuration(row.queueP90Ms),
      row.waitShare === null ? "-" : `${Math.round(row.waitShare * 100)}%`,
      formatDuration(row.totalMs),
      ...(machine ? [mib(row.vmLowP50MiB), mib(row.hostLowP50MiB), mib(row.vmSwapP90MiB)] : []),
    ]),
  ]);
}

export function formatStepComparison({ runnerTypes, steps }: StepComparison) {
  return table([
    ["STEP", ...runnerTypes],
    ...steps.map(({ name, p50MsByRunnerType }) => [
      name,
      ...runnerTypes.map((type) => formatDuration(p50MsByRunnerType.get(type) ?? null)),
    ]),
  ]);
}

// Keeps both ends of a long name, which tell similar ones apart, such as matrix jobs.
export function truncateMiddle(text: string, width: number) {
  if (text.length <= width) return text;
  const kept = width - 1;
  return `${text.slice(0, Math.ceil(kept / 2))}…${text.slice(text.length - Math.floor(kept / 2))}`;
}

// The verdict, then the jobs that used the most runner time, within 100 columns. `color` sets names
// in bold and the header and footer dim; the caller decides, from a terminal and NO_COLOR.
export function formatOverview({ sentences, header, rows, more }: Overview, { color }: { color: boolean }) {
  const dim = (text: string) => (color ? `\x1b[2m${text}\x1b[22m` : text);
  const bold = (text: string) => (color ? `\x1b[1m${text}\x1b[22m` : text);

  const cells = rows.map((row) => row.map(stripControlCharacters));
  const runnerColumn = header[1] === "runner";
  const firstNumber = runnerColumn ? 2 : 1;
  // A header wider than its column's values takes two lines, as "passed" over "on retry".
  const headings = header.map((word, column) => twoLines(word, Math.max(0, ...cells.map((row) => row[column]!.length))));
  const widths = header.map((_, column) => {
    const widest = Math.max(...headings[column]!.map((line) => line.length), ...cells.map((row) => row[column]!.length));
    return column === 1 && runnerColumn ? Math.min(widest, RUNNER_WIDTH) : widest;
  });
  const others = widths.slice(1).reduce((sum, width) => sum + width + 2, 0);
  widths[0] = Math.min(widths[0]!, Math.max(JOB_MIN_WIDTH, WIDTH - others));

  const line = (row: readonly string[]) =>
    row
      .map((cell, column) => {
        const fitted = truncateMiddle(cell, widths[column]!);
        return column >= firstNumber ? fitted.padStart(widths[column]!) : fitted.padEnd(widths[column]!);
      })
      .join("  ")
      .trimEnd();
  const headerLines = headings.some((lines) => lines.length > 1) ? [headings.map((lines) => (lines.length > 1 ? lines[0]! : "")), headings.map((lines) => lines.at(-1)!)] : [header];

  return [
    ...sentences.map((sentence) => wrap(sentence, bold)),
    ...(sentences.length > 0 ? [""] : []),
    ...headerLines.map((row) => dim(line(row))),
    ...cells.map(line),
    ...(more > 0 ? [dim(`and ${more} more, --all`)] : []),
  ].join("\n");
}

// Breaks a sentence at spaces to fit the width, with its names passed through `name`.
function wrap(sentence: Sentence, name: (text: string) => string) {
  let plain = "";
  const isName: boolean[] = [];
  for (const part of sentence) {
    const text = stripControlCharacters(typeof part === "string" ? part : part.name);
    plain += text;
    isName.push(...new Array<boolean>(text.length).fill(typeof part !== "string"));
  }

  const lines: string[] = [];
  let start = 0;
  while (start < plain.length) {
    let end = plain.length;
    if (end - start > WIDTH) {
      const space = plain.lastIndexOf(" ", start + WIDTH);
      end = space > start ? space : start + WIDTH;
    }
    // Each run of name or not-name characters is styled as one piece.
    let line = "";
    for (let at = start; at < end; ) {
      let next = at;
      while (next < end && isName[next] === isName[at]) next++;
      line += isName[at] ? name(plain.slice(at, next)) : plain.slice(at, next);
      at = next;
    }
    lines.push(line);
    start = plain[end] === " " ? end + 1 : end;
  }
  return lines.join("\n");
}

// A header split at the space that makes it narrowest, when that's still at least as wide as its
// column's values. Otherwise one line.
function twoLines(word: string, valueWidth: number): string[] {
  const splits = [...word.matchAll(/ /g)].map(({ index }) => [word.slice(0, index), word.slice(index + 1)]);
  const narrowest = splits.toSorted((a, b) => Math.max(a[0]!.length, a[1]!.length) - Math.max(b[0]!.length, b[1]!.length))[0];
  return narrowest && word.length > valueWidth ? narrowest : [word];
}
