import { type MemoryRule, notAProblemRule, type Review, type ReviewFinding } from "@runnerbox/contracts";
import { earlierId } from "./reviewPrompt.ts";

// The most open findings a review keeps, so carrying them from review to review can't grow a pull
// request's record without bound.
export const MAX_OPEN = 500;

// The priority, path and title a finding was first reported under, which name it however a later
// review words it.
const firstOf = (finding: Pick<ReviewFinding, "first" | "priority" | "path" | "title">) => finding.first ?? { priority: finding.priority, path: finding.path, title: finding.title };
// How a finding reads now.
const wordsOf = (finding: Pick<ReviewFinding, "priority" | "path" | "title">) => `${finding.priority}\n${finding.path}\n${finding.title}`;

// Which finding it is, as the pull request's record of findings left on its lines knows it.
export const findingKey = (finding: Pick<ReviewFinding, "first" | "priority" | "path" | "title">) => wordsOf(firstOf(finding));

// Whether the owner dismissed a finding on pull request `number`: a rule "Not a problem" kept on
// it starts as drafted (`notAProblemRule`), followed by the owner's reason when they gave one.
// Anywhere else a rule is only told to the reviewer.
export const dismissedOn = (number: number, rules: ReadonlyArray<MemoryRule>) => {
  const drafted = rules.filter((rule) => rule.from?.number === number).map((rule) => draftedFrom(rule.text));
  return (finding: ReviewFinding) => drafted.some((from) => from(finding));
};

// Whether a rule's text is the one "Not a problem" drafts for a finding, with or without a reason after it.
export const draftedFrom = (text: string) => (finding: ReviewFinding) => {
  const drafted = notAProblemRule(finding);
  return text === drafted || text.startsWith(`${drafted} `);
};

// One of each key, the later where two share it.
// The later keeps the earlier's marks, so a copy reported again without them never washes them off.
const onceEach = (findings: ReadonlyArray<ReviewFinding>) => {
  const byKey = new Map<string, ReviewFinding>();
  for (const finding of findings) {
    const was = byKey.get(findingKey(finding));
    byKey.set(findingKey(finding), was === undefined ? finding : withMarks(finding, [was]));
  }
  return [...byKey.values()];
};

// The P1s, then the newest, first. A review's own findings come after the ones it carried, so the
// later one is the newer.
const ranked = (findings: ReadonlyArray<ReviewFinding>) =>
  findings.map((finding, index) => ({ finding, index })).toSorted((a, b) => (a.finding.priority === b.finding.priority ? b.index - a.index : a.finding.priority === "P1" ? -1 : 1));
// The first `most` of `findings` by rank, in their own order.
const best = (findings: ReadonlyArray<ReviewFinding>, most: number) => {
  const kept = new Set(ranked(findings).slice(0, most).map(({ finding }) => finding));
  return findings.filter((finding) => kept.has(finding));
};

// What a review starts from: the open findings of `last`, the pull request's newest earlier finished
// review, those it carried unchecked included, each with the commit it was found on, and the reviewer is `shown` at most `most` of them,
// the lowest priority and then the oldest left out. Those `dismisses` matches are dismissed instead.
// Dismissed ones stay in the record, so one whose rule goes is open again.
export function earlierOpen(last: Review | undefined, dismisses: (finding: ReviewFinding) => boolean, most: number) {
  const findings = last === undefined ? [] : [...last.findings, ...(last.carried ?? []), ...(last.dismissed ?? [])].map((finding) => ({ ...finding, commit: finding.commit ?? last.headSha }));
  const open = findings.filter((finding) => !dismisses(finding));
  return { open, shown: best(open, most), dismissed: onceEach(findings.filter(dismisses)), dismisses };
}

type Earlier = ReturnType<typeof earlierOpen>;

// `finding` with every mark the findings it merges with carry, as well as its own.
function withMarks(finding: ReviewFinding, others: ReadonlyArray<ReviewFinding | undefined>): ReviewFinding {
  const marks = new Set([...(finding.linkedFrom ?? []), ...others.flatMap((other) => other?.linkedFrom ?? [])]);
  return marks.size === 0 ? finding : { ...finding, linkedFrom: [...marks] };
}

// A review's open findings: the earlier ones, open before it, that the reviewer didn't name in
// `named` as no longer holding, then what it found. It can name only the ones it was `shown`; the
// rest are carried unchecked. One it found again is the same finding, kept once, as it reads now,
// under its first key in `first`, and open whatever `named` says: the one it names in `earlier`
// when that's in the same file, else one that reads now exactly as it does. Each is taken once.
// One raised to P1 from a P2 takes its earlier one's place but no `first`, so it's new to the alert
// and the lines: a P1 with `first` was always first reported as a P1. One it found that the owner
// dismissed is dismissed, so a dismissal doesn't rest on the reviewer leaving it out. Past
// `MAX_OPEN`, the lowest priority and oldest are dropped and counted. Each found one's `earlier` is
// required, undefined when it names none, so a step on the way that drops it fails typecheck.
export function openFindings(earlier: Earlier, found: ReadonlyArray<ReviewFinding & { readonly earlier: string | undefined }>, named: ReadonlyArray<string>) {
  const submitted = found.map(({ earlier: was, ...finding }) => ({ was, finding }));
  const ids = new Map(earlier.shown.map((finding, index) => [earlierId(index), finding]));
  const reading = new Map(earlier.open.map((finding) => [wordsOf(finding), finding]));
  const taken = new Set<ReviewFinding>();
  const reported = submitted.flatMap(({ was, finding }) => {
    if (earlier.dismisses(finding)) return [];
    const byId = was === undefined ? undefined : ids.get(was);
    const same = [byId?.path === finding.path ? byId : undefined, reading.get(wordsOf(finding))].find((each) => each !== undefined && !taken.has(each));
    // A finding reported again keeps the marks of the earlier one it is (linkedFrom), so words found
    // in a private linked repository never lose their mark by being repeated.
    const marked = withMarks(finding, [same, ...earlier.open.filter((each) => findingKey(each) === findingKey(finding))]);
    if (same === undefined) return [marked];
    taken.add(same);
    const first = firstOf(same);
    return [finding.priority === "P1" && first.priority !== "P1" ? marked : { ...marked, first }];
  });
  const gone = new Set(earlier.shown.filter((_, index) => named.includes(earlierId(index))));
  const again = new Set(reported.map(findingKey));
  const closed = (finding: ReviewFinding) => taken.has(finding) || again.has(findingKey(finding));
  const fixed = earlier.open.filter((finding) => gone.has(finding) && !closed(finding));
  const all = [...earlier.open.filter((finding) => !gone.has(finding) && !closed(finding)), ...reported];
  const findings = best(all, MAX_OPEN);
  const carried = new Set<ReviewFinding>(earlier.open);
  const shown = new Set<ReviewFinding>(earlier.shown);
  const unchecked = findings.filter((finding) => carried.has(finding) && !shown.has(finding)).length;
  const dismissed = onceEach([...earlier.dismissed, ...submitted.map(({ finding }) => finding).filter(earlier.dismisses)]);
  return { findings, fixed, dismissed, unchecked, dropped: all.length - findings.length };
}

// The reviewer's score, held to what the open findings allow as the prompt defines it: 4 at most
// with any open, 3 with a P1. Its score may not have counted the ones it carried.
export const scoreWith = (score: number, findings: ReadonlyArray<Pick<ReviewFinding, "priority">>) =>
  Math.min(score, findings.some((finding) => finding.priority === "P1") ? 3 : findings.length > 0 ? 4 : 5);
