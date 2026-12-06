import type { RecentPulls, ReviewRepo } from "@runnerbox/contracts";
import { repoGroups } from "./repoGroups.ts";

// A repository's last 30 days as the first-visit dialog knows them: pull requests opened, "some"
// when GitHub's results were cut short but it was among them, null when it wasn't counted, and
// undefined when it wasn't asked about (an account a Connect session isn't approved for).
export type Opened = number | "some" | null | undefined;

// How busy, for ordering: a count, "some" just above none, and the rest as none.
const weight = (opened: Opened) => (typeof opened === "number" ? opened : opened === "some" ? 0.5 : 0);

// The dialog's rows and ticks as it opens, kept as they are while it's open: in each account the
// active repositories first, busiest first, then the rest by name, and the active ones ticked.
// No answer (an older server, a failed ask) counts none and ticks none.
export function firstVisitPick(repos: ReadonlyArray<ReviewRepo>, answer: RecentPulls | null) {
  const openedOf = new Map(answer?.map(({ repo, opened }) => [repo, opened]));
  const groups = repoGroups(repos).map(({ owner, repos: inGroup }) => ({
    owner,
    rows: inGroup.map(({ repo }) => ({ repo, opened: answer === null ? null : openedOf.get(repo) })).toSorted((a, b) => weight(b.opened) - weight(a.opened)),
  }));
  const rows = groups.flatMap((group) => group.rows);
  return {
    groups,
    ticked: new Set(rows.filter(({ opened }) => weight(opened) > 0).map(({ repo }) => repo)),
    counted: rows.some(({ opened }) => typeof opened === "number"),
    notCounted: rows.filter(({ opened }) => opened === null).map(({ repo }) => repo),
  };
}

// The figure in a row: a count, or nothing.
export const openedFigure = (opened: Opened) => (typeof opened === "number" ? String(opened) : "");

// What a screen reader hears after the repository's name.
export function openedWords(opened: Opened) {
  if (opened === "some") return "active in the last 30 days";
  if (opened === null) return "not counted";
  if (opened === undefined) return null;
  return `${opened === 1 ? "1 pull request" : `${opened} pull requests`} opened in 30 days`;
}

// The one line under the list when any repository wasn't counted.
export function notCountedWords({ groups, notCounted }: ReturnType<typeof firstVisitPick>) {
  const all = groups.reduce((total, group) => total + group.rows.length, 0);
  if (notCounted.length === 0) return null;
  if (notCounted.length === all) return "Pull requests weren't counted.";
  return notCounted.length <= 3 ? `Not counted: ${notCounted.join(", ")}.` : `${notCounted.length} repositories weren't counted.`;
}
