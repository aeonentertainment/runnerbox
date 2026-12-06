import { type MemoryRule, notAProblemRule, type Review, type ReviewFinding } from "@runnerbox/contracts";
import { earlierId } from "./reviewPrompt.ts";

// A finding as the pull request's record of findings left on its lines knows it.
export const findingKey = (finding: Pick<ReviewFinding, "priority" | "path" | "title">) => `${finding.priority}\n${finding.path}\n${finding.title}`;

// What a review starts from: the open findings of `last`, the pull request's newest earlier finished
// review, each with the commit it was found on, and the reviewer is `shown` at most `most` of them,
// the lowest priority and then the oldest left out. A finding is dismissed while a rule "Not a
// problem" drafted on this pull request is kept as drafted (`notAProblemRule`); anywhere else a rule
// is only told to the reviewer. Dismissed ones stay in the record, so one whose rule goes is open again.
export function earlierOpen(last: Review | undefined, rules: ReadonlyArray<MemoryRule>, most: number) {
  const findings = last === undefined ? [] : [...last.findings, ...(last.dismissed ?? [])].map((finding) => ({ ...finding, commit: finding.commit ?? last.headSha }));
  const dismissing = new Set(rules.filter((rule) => last !== undefined && rule.from?.number === last.number).map((rule) => rule.text));
  const isDismissed = (finding: ReviewFinding) => dismissing.has(notAProblemRule(finding));
  // Reported again after it was dismissed, the same finding is dismissed once.
  const dismissed = [...new Map(findings.filter(isDismissed).map((finding) => [findingKey(finding), finding])).values()];
  const open = findings.filter((finding) => !isDismissed(finding));
  // A review's own findings come after the ones it carried, so the later one is the newer.
  const ranked = open.map((finding, index) => ({ finding, index })).toSorted((a, b) => (a.finding.priority === b.finding.priority ? b.index - a.index : a.finding.priority === "P1" ? -1 : 1));
  const kept = new Set(ranked.slice(0, most).map(({ finding }) => finding));
  return { open, shown: open.filter((finding) => kept.has(finding)), dismissed };
}

// A review's open findings: the earlier ones, open before it, that the reviewer didn't name in
// `named` as no longer holding, then what it found. It can name only the ones it was `shown`; the
// rest are carried unchecked. One it found again under the same key is the same finding, kept once,
// as it reads now, and open whatever `named` says.
export function openFindings(earlier: { readonly open: ReadonlyArray<ReviewFinding>; readonly shown: ReadonlyArray<ReviewFinding> }, found: ReadonlyArray<ReviewFinding>, named: ReadonlyArray<string>) {
  const gone = new Set(earlier.shown.filter((_, index) => named.includes(earlierId(index))));
  const again = new Set(found.map(findingKey));
  const fixed = earlier.open.filter((finding) => gone.has(finding) && !again.has(findingKey(finding)));
  const carried = earlier.open.filter((finding) => !gone.has(finding) && !again.has(findingKey(finding)));
  const unchecked = carried.filter((finding) => !earlier.shown.includes(finding)).length;
  return { findings: [...carried, ...found], fixed, unchecked };
}

// The reviewer's score, held to what the open findings allow as the prompt defines it: 4 at most
// with any open, 3 with a P1. Its score may not have counted the ones it carried.
export const scoreWith = (score: number, findings: ReadonlyArray<Pick<ReviewFinding, "priority">>) =>
  Math.min(score, findings.some((finding) => finding.priority === "P1") ? 3 : findings.length > 0 ? 4 : 5);
