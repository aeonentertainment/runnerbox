import type { SyncProgress } from "./sync-jobs.ts";

export const count = (value: number) => value.toLocaleString("en-US");
export const plural = (value: number, word: string) => `${count(value)} ${word}${value === 1 ? "" : "s"}`;

// How long a line stays before the next, where a terminal can't rewrite it in place.
const PLAIN_LINE_MS = 10_000;

// "Reading 7 days of owner/name: 214 of ~530 jobs", estimated from the jobs per run read so far.
// Until a run with jobs is read, it counts runs.
export function progressLine(window: string, progress: SyncProgress) {
  if (progress.runsRead === 0) return `Reading ${window}...`;
  if (progress.jobsRead === 0) return `Reading ${window}: ${count(progress.runsRead)} of ~${plural(progress.runs, "run")}`;
  const estimate = Math.max(progress.jobsRead, Math.round((progress.jobsRead / progress.runsRead) * progress.runs));
  return `Reading ${window}: ${count(progress.jobsRead)} of ~${count(estimate)} jobs`;
}

// What a sync that stopped early read, for the note after the report. It claims only the runs
// from the newest that were all read, and counts the others apart.
export function coverage({ runs, runsRead, newestRead, readSince }: SyncProgress) {
  if (runsRead === 0) return "No run was read.";
  const of = `of ~${plural(runs, "run")}`;
  if (newestRead === 0 || readSince === null) return `It read ${count(runsRead)} ${of}, but not the newest, so the report leaves out the latest.`;
  const older = runsRead - newestRead;
  const besides = older > 0 ? `, and ${plural(older, "older run")} besides` : "";
  return `The report covers every run back to ${clockTime(readSince)}: the newest ${count(newestRead)} ${of}${besides}.`;
}

// What a report speaks for when it can't say it holds all of its window: a read that stopped early,
// or a log read offline, which doesn't say how much it holds.
export const readSoFar = (back: string | null) => (back === null ? "the jobs read so far" : `the jobs read so far, back to ${clockTime(back)}`);

export const clockTime = (time: string | Date) =>
  new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// One line rewritten in place on a terminal. Elsewhere, such as a log, a line now and then.
export function createProgressDisplay(stream: NodeJS.WriteStream, window: string) {
  let printedAt = 0;
  const show = (line: string) => {
    if (stream.isTTY) {
      // A line wider than the terminal wraps, and then \r can't take it back.
      stream.write(`\r\x1b[K${line.slice(0, (stream.columns || 80) - 1)}`);
    } else if (Date.now() - printedAt >= PLAIN_LINE_MS) {
      stream.write(`${line}\n`);
      printedAt = Date.now();
    }
  };
  show(`Reading ${window}...`);
  return {
    update: (progress: SyncProgress) => show(progressLine(window, progress)),
    clear: () => {
      if (stream.isTTY) stream.write("\r\x1b[K");
    },
  };
}
