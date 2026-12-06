import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { earlierId } from "./reviewPrompt.ts";

// The priority, path and title a finding was first reported under, which name it however a later
// review words it.
const firstOf = (finding: Pick<ReviewFinding, "first" | "priority" | "path" | "title">) => finding.first ?? { priority: finding.priority, path: finding.path, title: finding.title };

// Which finding it is, as the pull request's record of findings left on its lines knows it.
export const findingKey = (finding: Pick<ReviewFinding, "first" | "priority" | "path" | "title">) => {
  const { priority, path, title } = firstOf(finding);
  return `${priority}\n${path}\n${title}`;
};

// The rule "Not a problem" drafts for a finding in the app (NotAProblem.tsx). Kept as drafted, it
// names that finding, so a review stops carrying it whatever its reviewer says. A reworded one is
// only told to the reviewer, as every rule is.
const notAProblem = (finding: Pick<ReviewFinding, "path" | "title">) => `"${finding.title}" in ${finding.path} isn't a problem; don't report it.`;

// What a review starts from: the open findings of `last`, the pull request's newest earlier finished
// review, each with the commit it was found on. Ones a rule of the owner's dismisses are set apart.
// Past `most`, the lowest priority and then the oldest are left out, and the rest keep their order.
export function earlierOpen(last: Review | undefined, rules: ReadonlyArray<string>, most: number) {
  const findings = last === undefined ? [] : last.findings.map((finding) => ({ ...finding, commit: finding.commit ?? last.headSha }));
  const dismissing = new Set(rules);
  const dismissed = findings.filter((finding) => dismissing.has(notAProblem(finding)));
  const open = findings.filter((finding) => !dismissing.has(notAProblem(finding)));
  // A review's own findings come after the ones it carried, so the later one is the newer.
  const ranked = open.map((finding, index) => ({ finding, index })).toSorted((a, b) => (a.finding.priority === b.finding.priority ? b.index - a.index : a.finding.priority === "P1" ? -1 : 1));
  const kept = new Set(ranked.slice(0, most).map(({ finding }) => finding));
  return { open: open.filter((finding) => kept.has(finding)), dismissed, uncounted: open.length - kept.size };
}

// A review's open findings: the earlier ones, open before it, that the reviewer didn't name in
// `named` as no longer holding, then what it found. One it found again, by naming it in `earlier`
// or under the same key, is the same finding: kept once, as it reads now, under its first key, and
// open whatever `named` says. A name is taken only for a finding in the same file, and only by the
// first finding to give it, so a wrong one leaves the earlier finding open and the new one new.
export function openFindings(earlier: ReadonlyArray<ReviewFinding>, found: ReadonlyArray<ReviewFinding & { readonly earlier?: string }>, named: ReadonlyArray<string>) {
  const ids = new Map(earlier.map((finding, index) => [earlierId(index), finding]));
  const taken = new Set<string>();
  const kept = found.map(({ earlier: was, ...finding }) => {
    const same = was === undefined || taken.has(was) ? undefined : ids.get(was);
    if (was === undefined || same === undefined || same.path !== finding.path) return finding;
    taken.add(was);
    return { ...finding, first: firstOf(same) };
  });
  const gone = new Set(named);
  const again = new Set(kept.map(findingKey));
  const fixed = earlier.filter((finding, index) => gone.has(earlierId(index)) && !again.has(findingKey(finding)));
  const carried = earlier.filter((finding, index) => !gone.has(earlierId(index)) && !again.has(findingKey(finding)));
  return { findings: [...carried, ...kept], fixed };
}

// The reviewer's score, held to what the open findings allow as the prompt defines it: 4 at most
// with any open, 3 with a P1. Its score may not have counted the ones it carried.
export const scoreWith = (score: number, findings: ReadonlyArray<Pick<ReviewFinding, "priority">>) =>
  Math.min(score, findings.some((finding) => finding.priority === "P1") ? 3 : findings.length > 0 ? 4 : 5);
