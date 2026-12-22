import { type Evidence, type InboxItem, lateFindingId, type MergedPullRequest, notAProblemRule, type RepoMemory, type Review } from "@runnerbox/contracts";
import { DAY_MS, plural } from "./jobs.ts";

// What reviews ask of the owner, beside CI: merges owed a review for hours, one item per repository,
// and each pull request a review after merging found something to fix in. Worked out from the
// reviews view's merged rows and the reviews kept here, never from a model.

// The pass starts the oldest owed review once a minute when nothing else is queued, and a review
// takes about a quarter of an hour, so a few merges together clear well inside this. One still owed
// after it is waiting on the day's limit, or on something wrong, not on its turn.
export const OVERDUE_MS = 2 * 3_600_000;

const NO_EVIDENCE: Omit<Evidence, "reasons"> = { steps: [], attempts: [], machine: null, launcher: [], durations: [], breakdown: [] };
const MAX_NAMED = 5;
const iso = (ms: number) => new Date(ms).toISOString();

// "#36", "#36 and #42", or the first few and how many more.
function named(numbers: ReadonlyArray<number>) {
  const shown = numbers.slice(0, MAX_NAMED).map((number) => `#${number}`);
  const more = numbers.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length <= 1 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

// A repository's merges with no review of the head they merged with, each merged over OVERDUE_MS
// ago or past its week. `at` is when the newest of them went overdue.
function owedItems(merged: ReadonlyArray<MergedPullRequest>, now: number): InboxItem[] {
  const overdue = merged.filter((row) => row.review === undefined && (row.ended === true || now - Date.parse(row.mergedAt) >= OVERDUE_MS));
  return [...Map.groupBy(overdue, (row) => row.repo)].map(([repo, rows]) => {
    const oldestFirst = rows.toSorted((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt));
    const waiting = oldestFirst.filter((row) => row.ended !== true).map((row) => row.number);
    const ended = oldestFirst.filter((row) => row.ended === true).map((row) => row.number);
    const happened = [
      waiting.length > 0 ? `${named(waiting)} merged over 2 hours ago, and no review of the commit ${waiting.length === 1 ? "it" : "each"} merged with has started.` : null,
      ended.length > 0 ? `${named(ended)} went 7 days without one, so ${ended.length === 1 ? "it isn't" : "they aren't"} reviewed on ${ended.length === 1 ? "its" : "their"} own any more.` : null,
    ];
    return {
      id: `unreviewed_merges:${repo}`,
      kind: "unreviewed_merges",
      group: "needs_you",
      quiet: null,
      verdict: null,
      repo,
      install: null,
      title: rows.length === 1 ? `A pull request merged on ${repo} without a review` : `${rows.length} pull requests merged on ${repo} without a review`,
      happened: happened.filter((line) => line !== null).join(" "),
      why: "Reviews of merged code start only when open pull requests leave room under the day's automatic limit, at most half of it, so on a busy day they wait. Until one runs, no review has read the code as it merged, and it's already on the base branch.",
      action: "Open each on Pull requests and press Review, or raise the daily limit in Settings, Reviews.",
      cost: { level: "nothing_yet", text: "Merged without a review" },
      at: iso(Math.max(...rows.map((row) => Date.parse(row.mergedAt) + OVERDUE_MS))),
      evidence: { ...NO_EVIDENCE, reasons: oldestFirst.map((row) => `#${row.number} merged ${row.mergedAt} at ${row.headSha.slice(0, 7)} into ${row.base}${row.ended === true ? ", 7 days without a review" : ""}`) },
      pulls: oldestFirst.map((row) => ({ number: row.number, title: row.title })),
    } satisfies InboxItem;
  });
}

// One item for each pull request whose newest review after merging, finished in the last `days`,
// still has a P1 the owner hasn't said is not a problem. Saying so on each, or a newer review after
// merging that finds none, ends it; otherwise only the owner's settle does, since nothing here can
// tell a fix landed in another pull request.
function lateItems(reviewed: ReadonlyArray<Review>, memory: ReadonlyArray<RepoMemory>, now: number, days: number): InboxItem[] {
  const rules = new Map(memory.map((repo) => [repo.repo, new Set(repo.rules.map((rule) => rule.text))]));
  const newest = [...Map.groupBy(reviewed, (review) => `${review.repo}#${review.number}`).values()].flatMap((reviews) => reviews.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 1));
  return newest.flatMap((review) => {
    const at = review.finishedAt ?? review.startedAt;
    if (now - Date.parse(at) >= days * DAY_MS) return [];
    const dismissed = rules.get(review.repo) ?? new Set<string>();
    const open = review.findings.filter((finding) => finding.priority === "P1" && !dismissed.has(notAProblemRule(finding)));
    if (open.length === 0) return [];
    return [
      {
        id: lateFindingId(review.repo, review.number),
        kind: "late_finding",
        group: "needs_you",
        quiet: null,
        verdict: null,
        repo: review.repo,
        install: null,
        title: `A review after merging found ${open.length} to fix in ${review.repo} #${review.number}`,
        happened: `#${review.number} merged into ${review.base} before it was reviewed. The review after merging found ${plural(open.length, "P1")}, so that code is on ${review.base} now.`,
        why: "A P1 is something to fix before merging, and this pull request merged first.",
        action: "Open it on Pull requests and fix it in a new pull request, then settle this. If a finding isn't a problem, say so on it there, and once every one is, this goes on its own.",
        cost: { level: "nothing_yet", text: `Already on ${review.base}` },
        at,
        evidence: { ...NO_EVIDENCE, reasons: open.map((finding) => `P1 in ${finding.path}, lines ${finding.startLine} to ${finding.endLine}, at ${review.headSha.slice(0, 7)}`) },
        pulls: [{ number: review.number, title: review.title }],
      } satisfies InboxItem,
    ];
  });
}

export function reviewItems(input: { readonly merged: ReadonlyArray<MergedPullRequest> | null; readonly reviewed: ReadonlyArray<Review>; readonly memory: ReadonlyArray<RepoMemory>; readonly now: number; readonly days: number }): InboxItem[] {
  return [...owedItems(input.merged ?? [], input.now), ...lateItems(input.reviewed, input.memory, input.now, input.days)];
}
