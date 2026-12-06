import { type MemoryRule, notAProblemRule, type Review, type ReviewFinding } from "@runnerbox/contracts";
import { earlierId } from "./reviewPrompt.ts";

// The most open findings a review keeps, so carrying them from review to review can't grow a pull
// request's record without bound.
export const MAX_OPEN = 500;

// A finding as the pull request's record of findings left on its lines knows it.
export const findingKey = (finding: Pick<ReviewFinding, "priority" | "path" | "title">) => `${finding.priority}\n${finding.path}\n${finding.title}`;

// Whether the owner dismissed a finding on pull request `number`: a rule "Not a problem" drafted on
// it is kept as drafted (`notAProblemRule`). Anywhere else a rule is only told to the reviewer.
export const dismissedOn = (number: number, rules: ReadonlyArray<MemoryRule>) => {
  const texts = new Set(rules.filter((rule) => rule.from?.number === number).map((rule) => rule.text));
  return (finding: ReviewFinding) => texts.has(notAProblemRule(finding));
};

// One of each key, the later where two share it.
const onceEach = (findings: ReadonlyArray<ReviewFinding>) => [...new Map(findings.map((finding) => [findingKey(finding), finding])).values()];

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
// review, each with the commit it was found on, and the reviewer is `shown` at most `most` of them,
// the lowest priority and then the oldest left out. Those `dismisses` matches are dismissed instead.
// Dismissed ones stay in the record, so one whose rule goes is open again.
export function earlierOpen(last: Review | undefined, dismisses: (finding: ReviewFinding) => boolean, most: number) {
  const findings = last === undefined ? [] : [...last.findings, ...(last.dismissed ?? [])].map((finding) => ({ ...finding, commit: finding.commit ?? last.headSha }));
  const open = findings.filter((finding) => !dismisses(finding));
  return { open, shown: best(open, most), dismissed: onceEach(findings.filter(dismisses)), dismisses };
}

type Earlier = ReturnType<typeof earlierOpen>;

// A review's open findings: the earlier ones, open before it, that the reviewer didn't name in
// `named` as no longer holding, then what it found. It can name only the ones it was `shown`; the
// rest are carried unchecked. One it found again under the same key is the same finding, kept once,
// as it reads now, and open whatever `named` says. One it found that the owner dismissed is
// dismissed, so a dismissal doesn't rest on the reviewer leaving it out. Past `MAX_OPEN`, the lowest
// priority and oldest are dropped and counted.
export function openFindings(earlier: Earlier, found: ReadonlyArray<ReviewFinding>, named: ReadonlyArray<string>) {
  const reported = found.filter((finding) => !earlier.dismisses(finding));
  const gone = new Set(earlier.shown.filter((_, index) => named.includes(earlierId(index))));
  const again = new Set(reported.map(findingKey));
  const fixed = earlier.open.filter((finding) => gone.has(finding) && !again.has(findingKey(finding)));
  const all = [...earlier.open.filter((finding) => !gone.has(finding) && !again.has(findingKey(finding))), ...reported];
  const findings = best(all, MAX_OPEN);
  const carried = new Set<ReviewFinding>(earlier.open);
  const shown = new Set<ReviewFinding>(earlier.shown);
  const unchecked = findings.filter((finding) => carried.has(finding) && !shown.has(finding)).length;
  const dismissed = onceEach([...earlier.dismissed, ...found.filter(earlier.dismisses)]);
  return { findings, fixed, dismissed, unchecked, dropped: all.length - findings.length };
}

// The reviewer's score, held to what the open findings allow as the prompt defines it: 4 at most
// with any open, 3 with a P1. Its score may not have counted the ones it carried.
export const scoreWith = (score: number, findings: ReadonlyArray<Pick<ReviewFinding, "priority">>) =>
  Math.min(score, findings.some((finding) => finding.priority === "P1") ? 3 : findings.length > 0 ? 4 : 5);
