import { formatDuration } from "./format-report.ts";
import { elapsedMs, type JobRecord } from "./job-record.ts";
import { type GroupBy, percentile, runnerGroup } from "./report.ts";
import type { Overview, Sentence } from "./report-overview.ts";

// Steps every runner type typically finishes under this are folded into one line.
const QUICK_MS = 1_000;
// With at least this many passing runs, the nearest-rank P90 is a time 1 in 10 or more reached.
const SLOW_MIN_RUNS = 10;

// A pinned action's commit tells no two steps apart, and takes half the line.
export const stepLabel = (name: string) => name.replace(/@[0-9a-f]{40}\b/g, "");

const present = <T>(value: T | null): value is T => value !== null;
const share = (part: number, whole: number) => (whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`);
const times = (count: number) => (count === 1 ? "once" : `${count} times`);

type Options = { by: GroupBy; window: string };

// What `report --job` says about one job: how long it takes, and where that time goes, from its
// passing runs. With more than one runner type, where a slower one spends its extra time.
export function jobStepsOf(records: readonly JobRecord[], job: string, { by, window }: Options): Overview {
  const passed = records.filter((record) => record.job === job && record.runner !== null && record.conclusion === "success");
  if (passed.length === 0) {
    return { sentences: [[{ name: job }, ` didn't pass in ${window}, so there are no step times to show.`]], header: [], rows: [], footer: null };
  }

  const typical = (group: readonly JobRecord[]) => percentile(group.map((record) => elapsedMs(record.startedAt, record.completedAt)).filter(present), 50) ?? 0;
  // Fastest runner type first, so the table reads from the quickest.
  const groups = [...Map.groupBy(passed, (record) => runnerGroup(record, by))].toSorted(([, a], [, b]) => typical(a) - typical(b));
  const names = [...new Set(passed.flatMap((record) => record.steps.filter((step) => step.conclusion !== "skipped").map((step) => step.name)))];
  const timesOf = (group: readonly JobRecord[], name: string) =>
    group.flatMap((record) => record.steps).filter((step) => step.name === name && step.conclusion !== "skipped").map((step) => step.ms).filter(present);
  const steps = names.map((name) => ({
    name,
    byType: groups.map(([, group]) => {
      const values = timesOf(group, name);
      return { p50: percentile(values, 50), p90: percentile(values, 90), total: values.reduce((sum, ms) => sum + ms, 0) };
    }),
  }));
  const shown = steps.filter((step) => step.byType.some(({ p50 }) => (p50 ?? 0) >= QUICK_MS));
  const quick = steps.length - shown.length;
  const footer = quick === 0 ? null : `and ${quick} ${quick === 1 ? "step" : "steps"} under 1s`;

  const [first] = groups;
  const last = groups.at(-1);
  const at = (step: (typeof steps)[number], index: number) => step.byType[index] ?? { p50: null, p90: null, total: 0 };

  if (first && groups.length === 1) {
    const [type, group] = first;
    const total = steps.reduce((sum, step) => sum + at(step, 0).total, 0);
    const p90 = percentile(group.map((record) => elapsedMs(record.startedAt, record.completedAt)).filter(present), 90);
    const sentences: Sentence[] = [
      [{ name: job }, ` passed ${times(group.length)} on ${type} in ${window}: typically ${formatDuration(typical(group))}${group.length >= SLOW_MIN_RUNS && p90 !== null ? `, and at least 1 in 10 took ${formatDuration(p90)} or more` : ""}.`],
    ];
    const [biggest] = steps.toSorted((a, b) => at(b, 0).total - at(a, 0).total);
    if (biggest && total > 0) {
      sentences.push([{ name: stepLabel(biggest.name) }, ` takes the most of it: typically ${formatDuration(at(biggest, 0).p50)}, ${share(at(biggest, 0).total, total)} of the job's step time.`]);
    }
    return {
      sentences,
      header: ["step", "typical", "slow", "share"],
      rows: shown.map((step) => [stepLabel(step.name), formatDuration(at(step, 0).p50), formatDuration(at(step, 0).p90), share(at(step, 0).total, total)]),
      footer,
    };
  }

  const ran = groups.map(([type, group]) => `${times(group.length)} on ${type}, typically ${formatDuration(typical(group))}`);
  const sentences: Sentence[] = [[{ name: job }, ` passed ${ran.slice(0, -1).join(", ")} and ${ran.at(-1)}, in ${window}.`]];
  // The slowest runner type against the fastest, and the step that makes up most of the gap.
  if (first && last) {
    const slowest = groups.length - 1;
    const gap = typical(last[1]) - typical(first[1]);
    const [widest] = steps.map((step) => ({ step, gap: (at(step, slowest).p50 ?? 0) - (at(step, 0).p50 ?? 0) })).toSorted((a, b) => b.gap - a.gap);
    if (gap > 0 && widest && widest.gap > 0) {
      sentences.push([`On ${last[0]} it typically takes ${formatDuration(gap)} longer than on ${first[0]}, most of it in `, { name: stepLabel(widest.step.name) }, `: ${formatDuration(widest.gap)} longer.`]);
    }
  }
  return {
    sentences,
    header: ["step", ...groups.map(([type]) => type)],
    rows: shown.map((step) => [stepLabel(step.name), ...groups.map((_, index) => formatDuration(at(step, index).p50))]),
    footer,
  };
}
