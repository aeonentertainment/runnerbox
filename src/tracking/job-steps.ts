import { formatDuration } from "./format-report.ts";
import { elapsedMs, type JobRecord } from "./job-record.ts";
import { type GroupBy, percentile, runnerGroup } from "./report.ts";
import type { Overview, Sentence } from "./report-overview.ts";

// Steps every runner type typically finishes under this are folded into one line.
const QUICK_MS = 1_000;
// With at least this many measured runs, the nearest-rank P90 is a time 1 in 10 or more reached.
const SLOW_MIN_RUNS = 10;
// The table's width, what the step column keeps, and a time's widest cell ("59m 59s"). Runner
// types too long to fit beside them become lettered columns, named under the table.
const WIDTH = 100;
const STEP_MIN_WIDTH = 24;
const CELL_WIDTH = 7;

// A pinned action's commit tells no two steps apart, and takes half the line.
export const stepLabel = (name: string) => name.replace(/@[0-9a-f]{40}\b/g, "");

const present = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;
const share = (part: number, whole: number) => (whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`);
const times = (count: number) => (count === 1 ? "once" : `${count} times`);
// A time in a sentence: one that rounds to nothing still took some.
const said = (ms: number) => (ms < QUICK_MS ? "under 1s" : formatDuration(ms));

// One run's time in each step, by the name it's shown with. Steps shown alike, such as two
// commits of one action or two "Build" steps, add up. Only measured steps count.
function stepTimes(record: JobRecord) {
  const byName = new Map<string, number>();
  for (const step of record.steps) {
    if (step.conclusion === "skipped" || step.ms === null) continue;
    const name = stepLabel(step.name);
    byName.set(name, (byName.get(name) ?? 0) + step.ms);
  }
  return byName;
}

type Options = { by: GroupBy; window: string };

// What `report --job` says about one job: how long it takes and where that time goes, from its
// passing runs with measured times. With more than one runner type, how much longer the slowest
// takes, and the step that makes up most of that when one does.
export function jobStepsOf(records: readonly JobRecord[], job: string, { by, window }: Options): Overview {
  const passed = records
    .filter((record) => record.job === job && record.runner !== null && record.conclusion === "success")
    .map((record) => ({ record, duration: elapsedMs(record.startedAt, record.completedAt), steps: stepTimes(record) }));
  // Fastest runner type first, so the table reads from the quickest. A type with no measured run
  // has nothing to say.
  const groups = [...Map.groupBy(passed, ({ record }) => runnerGroup(record, by))]
    .map(([type, runs]) => {
      const durations = runs.map(({ duration }) => duration).filter(present);
      return { type, runs, count: durations.length, typical: percentile(durations, 50), slow: percentile(durations, 90) };
    })
    .filter((group) => group.typical !== null)
    .toSorted((a, b) => (a.typical ?? 0) - (b.typical ?? 0));
  const first = groups[0];
  const last = groups.at(-1);
  if (!first || !last) return { sentences: [[{ name: job }, ` has no passing run with its time recorded in ${window}, so there are no step times to show.`]], header: [], rows: [], footer: null };

  const names = [...new Set(groups.flatMap((group) => group.runs.flatMap(({ steps }) => [...steps.keys()])))];
  const steps = names.map((name) => ({
    name,
    byType: groups.map((group) => {
      const values = group.runs.map(({ steps: byName }) => byName.get(name)).filter(present);
      return { p50: percentile(values, 50), p90: percentile(values, 90), total: values.reduce((sum, ms) => sum + ms, 0) };
    }),
  }));
  const at = (step: (typeof steps)[number], index: number) => step.byType[index] ?? { p50: null, p90: null, total: 0 };
  const shown = steps.filter((step) => step.byType.some(({ p50 }) => (p50 ?? 0) >= QUICK_MS));
  const quick = steps.length - shown.length;
  const quickLine = quick === 0 ? [] : [`and ${quick} ${quick === 1 ? "step" : "steps"} under 1s`];

  if (groups.length === 1) {
    const total = steps.reduce((sum, step) => sum + at(step, 0).total, 0);
    const slow = first.count >= SLOW_MIN_RUNS && first.slow !== null ? `, and at least 1 in 10 took ${said(first.slow)} or more` : "";
    const sentences: Sentence[] = [[{ name: job }, ` passed ${times(first.count)} on ${first.type} in ${window}: typically ${said(first.typical ?? 0)}${slow}.`]];
    const [biggest] = steps.toSorted((a, b) => at(b, 0).total - at(a, 0).total);
    if (biggest && total > 0) {
      sentences.push([{ name: biggest.name }, ` takes the most of it: typically ${said(at(biggest, 0).p50 ?? 0)}, ${share(at(biggest, 0).total, total)} of the job's step time.`]);
    }
    return {
      sentences,
      header: ["step", "typical", "slow", "share"],
      rows: shown.map((step) => [step.name, formatDuration(at(step, 0).p50), formatDuration(at(step, 0).p90), share(at(step, 0).total, total)]),
      footer: quickLine[0] ?? null,
    };
  }

  const ran = groups.map((group) => `${times(group.count)} on ${group.type}, typically ${said(group.typical ?? 0)}`);
  const sentences: Sentence[] = [[{ name: job }, ` passed ${ran.slice(0, -1).join(", ")} and ${ran.at(-1)}, in ${window}.`]];
  const gap = (last.typical ?? 0) - (first.typical ?? 0);
  if (gap > 0) {
    // Only a step both runner types have can account for the gap, and only one that makes up more
    // than half of it is named.
    const slowest = groups.length - 1;
    const [widest] = steps
      .filter((step) => at(step, 0).p50 !== null && at(step, slowest).p50 !== null)
      .map((step) => ({ step, gap: (at(step, slowest).p50 ?? 0) - (at(step, 0).p50 ?? 0) }))
      .toSorted((a, b) => b.gap - a.gap);
    const longer = `On ${last.type} it typically takes ${formatDuration(gap)} longer than on ${first.type}`;
    sentences.push(widest && widest.gap > gap / 2 ? [`${longer}, most of it in `, { name: widest.step.name }, `: ${formatDuration(widest.gap)} longer.`] : [`${longer}.`]);
  }

  // Runner types that don't fit beside the step column are lettered, and named under the table.
  const fits = STEP_MIN_WIDTH + groups.reduce((sum, group) => sum + Math.max(group.type.length, CELL_WIDTH) + 2, 0) <= WIDTH;
  const letter = (index: number) => String.fromCharCode(65 + index);
  const legend = fits ? [] : groups.map((group, index) => `${letter(index)}: ${group.type}`);
  return {
    sentences,
    header: ["step", ...groups.map((group, index) => (fits ? group.type : letter(index)))],
    rows: shown.map((step) => [step.name, ...groups.map((_, index) => formatDuration(at(step, index).p50))]),
    footer: [...quickLine, ...legend].join("\n") || null,
  };
}
