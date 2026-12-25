import { formatDuration } from "./format-report.ts";
import type { JobSummary } from "./report.ts";

// A sentence in parts, with the names a renderer can set apart from the words around them.
export type Sentence = readonly (string | { name: string })[];

// The table's cells are already words, so a renderer only lays them out. The job is the first
// column, and every column after the runner's holds a number.
export type Overview = {
  sentences: Sentence[];
  header: string[];
  rows: string[][];
  // A last line on what the table leaves out, or null.
  footer: string | null;
};

const TOP_ROWS = 10;
// A typical wait shorter than this isn't worth a sentence.
const WAIT_WORTH_SAYING_MS = 30_000;
// Jobs with fewer measured waits than this aren't compared: their slowest tenth would be one or two.
const WAIT_MIN = 10;
// How many times its typical wait a job's slow waits (P90) must be to be mentioned.
const SOMETIMES_TIMES = 3;

// Seconds while they still matter, then hours and minutes.
const formatRunnerTime = (ms: number) => {
  if (ms < 3_600_000) return formatDuration(ms);
  const minutes = Math.round(ms / 60_000);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
};

const formatShare = (share: number) => (share > 0 && share < 0.01 ? "<1%" : share > 0.99 && share < 1 ? ">99%" : `${Math.round(share * 100)}%`);

// What the report says first and what its table shows: the jobs that use the most runner time.
// `window` reads after "in", as "the last 7 days". Rows come sorted by runner time.
export function overviewOf(summaries: readonly JobSummary[], { window, all }: { window: string; all: boolean }): Overview {
  const totalMs = summaries.reduce((sum, row) => sum + row.totalMs, 0);
  // A runner column only when jobs ran on more than one kind, since otherwise it says nothing.
  const runnerColumn = new Set(summaries.map((row) => row.runnerType)).size > 1;
  // And one for jobs that never got a runner, only when some didn't.
  const noRunnerColumn = summaries.some((row) => row.noRunner > 0);
  const rows = all ? summaries : summaries.slice(0, TOP_ROWS);
  // The workflow is named only where two workflows have a job of the same name.
  const workflows = Map.groupBy(summaries, (row) => row.job);
  const jobLabel = (row: JobSummary) =>
    row.workflow !== null && new Set(workflows.get(row.job)?.map((other) => other.workflow)).size > 1 ? `${row.workflow} / ${row.job}` : row.job;
  return {
    sentences: verdict(summaries, totalMs, (row) => ({ name: runnerColumn ? `${jobLabel(row)} on ${row.runnerType}` : jobLabel(row) }), window),
    header: ["job", ...(runnerColumn ? ["runner"] : []), "ran", "failed", "passed on retry", ...(noRunnerColumn ? ["no runner"] : []), "typical", "slow", "wait", "share"],
    rows: rows.map((row) => [
      jobLabel(row),
      ...(runnerColumn ? [row.runnerType] : []),
      String(row.ran),
      String(row.failed),
      String(row.passedOnRetry),
      ...(noRunnerColumn ? [String(row.noRunner)] : []),
      formatDuration(row.p50Ms),
      formatDuration(row.p90Ms),
      formatDuration(row.queueP50Ms),
      totalMs === 0 ? "-" : formatShare(row.totalMs / totalMs),
    ]),
    footer: summaries.length > rows.length ? `and ${summaries.length - rows.length} more, --all` : null,
  };
}

// Up to three sentences, each left out when the data doesn't support it. It never estimates savings.
function verdict(summaries: readonly JobSummary[], totalMs: number, name: (row: JobSummary) => { name: string }, window: string): Sentence[] {
  const sentences: Sentence[] = [];

  const top = summaries[0];
  if (top && top.totalMs > 0) {
    sentences.push(
      top.totalMs === totalMs
        ? [name(top), ` used all ${formatRunnerTime(totalMs)} of runner time in ${window}.`]
        : [name(top), ` used the most runner time: ${formatRunnerTime(top.totalMs)}, ${formatShare(top.totalMs / totalMs)} of ${formatRunnerTime(totalMs)} in ${window}.`],
    );
  }

  // Flaky only on the evidence that counts: a retry of the same commit passed.
  const flaky = summaries.filter((row) => row.passedOnRetry > 0).toSorted((a, b) => b.passedOnRetry - a.passedOnRetry);
  const [flakiest] = flaky;
  if (flakiest) {
    const others = flaky.length - 1;
    sentences.push([
      name(flakiest),
      ` looks flaky: ${flakiest.passedOnRetry} of the ${flakiest.ran} times it ran, it failed and a later retry of the same commit passed.`,
      ...(others > 0 ? [` ${others === 1 ? "One other job" : `${others} other jobs`} did too.`] : []),
    ]);
  }

  const waiting = summaries
    .filter((row) => row.waits >= WAIT_MIN && (row.queueP50Ms ?? 0) >= WAIT_WORTH_SAYING_MS)
    .toSorted((a, b) => (b.queueP50Ms ?? 0) - (a.queueP50Ms ?? 0));
  const [longest] = waiting;
  if (longest?.queueP50Ms != null) {
    // Its slow waits get a word only when they're far longer than typical; the table has the rest.
    // With at least 10 waits, the nearest-rank P90 is one that 1 in 10 or more reached.
    const sometimes = longest.queueP90Ms !== null && longest.queueP90Ms >= SOMETIMES_TIMES * longest.queueP50Ms ? `, and sometimes ${formatDuration(longest.queueP90Ms)}` : "";
    sentences.push([name(longest), ` waits longest for a runner: typically ${formatDuration(longest.queueP50Ms)} over its ${longest.waits} runs${sometimes}.`]);
  }
  return sentences;
}
