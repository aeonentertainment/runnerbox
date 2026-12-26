import { type Evidence, type InboxItem, lateFindingId, type MergedPullRequest, type RepoMemory, type Review } from "@runnerbox/contracts";
import { type AccountPause, PAUSED, pausedWords } from "../reviews/accountPause.ts";
import { dismissedOn } from "../reviews/openFindings.ts";
import { DAY_MS, plural } from "./jobs.ts";

// What reviews ask of the owner: merges owed a review for hours, by repository, P1s found after
// merging, and reviews paused while the Claude account on the server can't be used.

// Owed reviews start one at a time, about a quarter of an hour each, so a few merges clear well inside this.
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

// A repository's merges still owed a review past OVERDUE_MS or their week; `at` is when the newest
// went overdue. `paused` is why reviews wait for the Claude account, when they do, which is then why.
// `unlimited` once the owner turned the daily limit off.
function owedItems(merged: ReadonlyArray<MergedPullRequest>, now: number, paused: string | null, unlimited: boolean): InboxItem[] {
  const overdue = merged.filter((row) => row.review === undefined && (row.ended === true || now - Date.parse(row.mergedAt) >= OVERDUE_MS));
  return [...Map.groupBy(overdue, (row) => row.repo)].map(([repo, rows]) => {
    const oldestFirst = rows.toSorted((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt));
    const waiting = oldestFirst.filter((row) => row.ended !== true).map((row) => row.number);
    const ended = oldestFirst.filter((row) => row.ended === true).map((row) => row.number);
    const happened = [waiting.length > 0 ? `${named(waiting)} waited over 2 hours.` : null, ended.length > 0 ? `${named(ended)} went 7 days, so only Review reviews ${ended.length === 1 ? "it" : "them"} now.` : null];
    // The daily limit only helps what still waits its turn, and not while the account can't be used;
    // without one, what waits its turn is said as that.
    const waits = waiting.length > 0;
    const limited = waits && paused === null;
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
      why: limited ? (unlimited ? "Reviews after merging run one at a time, after open pull requests." : "Reviews after merging get at most half the day's limit, after open pull requests.") : waits && paused !== null ? paused : "None started within the 7 days merges are reviewed for.",
      action: limited ? (unlimited ? "They're reviewed in turn, or press Review on each for sooner." : "Press Review on each, or raise the daily limit in Settings, Reviews.") : waits ? "They're reviewed once the account works, or press Review on each then." : "Press Review on each.",
      cost: { level: "nothing_yet", text: "Merged without a review" },
      at: iso(Math.max(...rows.map((row) => Date.parse(row.mergedAt) + OVERDUE_MS))),
      evidence: { ...NO_EVIDENCE, reasons: oldestFirst.map((row) => `#${row.number} merged ${row.mergedAt} at ${row.headSha.slice(0, 7)} into ${row.base}${row.ended === true ? ", 7 days without a review" : ""}`) },
      pulls: oldestFirst.map((row) => ({ number: row.number, title: row.title })),
    } satisfies InboxItem;
  });
}

// Each head and base whose newest review, as the view reads it, ran after merging, inside `days`, and
// has a P1 not dismissed on its pull request. Otherwise only the owner's settle ends it.
function lateItems(kept: ReadonlyArray<Review>, memory: ReadonlyArray<RepoMemory>, now: number, days: number): InboxItem[] {
  const rules = new Map(memory.map((repo) => [repo.repo, repo.rules]));
  const newest = [...Map.groupBy(kept, (review) => JSON.stringify([review.repo, review.headSha, review.base])).values()].flatMap((reviews) => reviews.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 1));
  return newest.flatMap((review) => {
    if (review.merged !== true || review.state !== "done") return [];
    const at = review.finishedAt ?? review.startedAt;
    if (now - Date.parse(at) >= days * DAY_MS) return [];
    const dismissed = dismissedOn(review.number, rules.get(review.repo) ?? []);
    // A local model's review carries earlier findings it didn't check, which are still open.
    const open = [...review.findings, ...(review.carried ?? [])].filter((finding) => finding.priority === "P1" && !dismissed(finding));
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
        happened: `The review after merging found ${plural(open.length, "P1")}, already on ${review.base}.`,
        why: "A P1 should be fixed before merging.",
        action: "Fix it in a new pull request, then settle this. Marking each P1 Not a problem also ends it.",
        cost: { level: "nothing_yet", text: `Already on ${review.base}` },
        at,
        evidence: { ...NO_EVIDENCE, reasons: open.map((finding) => `P1 in ${finding.path}, lines ${finding.startLine} to ${finding.endLine}, at ${review.headSha.slice(0, 7)}`) },
        pulls: [{ number: review.number, title: review.title }],
      } satisfies InboxItem,
    ];
  });
}

// One item while reviews are paused, in the notice's words, gone once they resume. Its id and `at`
// are when the pause began, the same across its tries, so a new pause after one ended is a new item
// that a device announces again and that undoes a settle.
export function pausedItem(pause: AccountPause): InboxItem {
  const { cause, fix } = pausedWords(pause.problem);
  const said = `${cause.charAt(0).toUpperCase()}${cause.slice(1)}`;
  return {
    id: `reviews_paused:${iso(pause.since)}`,
    kind: "reviews_paused",
    group: "needs_you",
    quiet: null,
    verdict: null,
    repo: null,
    install: null,
    title: PAUSED,
    happened: said,
    why: "No review starts on its own until the account works; then they start again by themselves.",
    action: fix,
    cost: { level: "slower", text: "No reviews" },
    at: iso(pause.since),
    evidence: { ...NO_EVIDENCE, reasons: [`Reviews paused since ${iso(pause.since)}, tried ${plural(pause.tries, "time")}`] },
  };
}

export function reviewItems(input: { readonly merged: ReadonlyArray<MergedPullRequest> | null; readonly kept: ReadonlyArray<Review>; readonly memory: ReadonlyArray<RepoMemory>; readonly now: number; readonly days: number; readonly paused?: string | null; readonly unlimited?: boolean }): InboxItem[] {
  return [...owedItems(input.merged ?? [], input.now, input.paused ?? null, input.unlimited === true), ...lateItems(input.kept, input.memory, input.now, input.days)];
}
