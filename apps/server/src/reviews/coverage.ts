import type { Review, ReviewCoverage } from "@runnerbox/contracts";

// What a review that read the change in parts says about how much it read. One that didn't read
// every part never says there's nothing to fix, and never passes a check: it says what it read.

export const readWhole = (review: Pick<Review, "coverage">) => review.coverage === undefined || review.coverage.read >= review.coverage.parts;

const WHY: Record<ReviewCoverage["skipped"][number]["why"], string> = {
  too_big: "too big to hold in view",
  too_many: "past the most a review reads",
  out_of_time: "the review's time ran out",
  no_answer: "the model gave no answer that could be read",
};

export const coverageSaid = (coverage: ReviewCoverage) => `Read ${coverage.read} of ${coverage.parts} ${coverage.parts === 1 ? "change" : "changes"}`;

// Why the parts it didn't read weren't, most first, as one sentence.
export function skippedSaid(coverage: ReviewCoverage) {
  const counts = new Map<string, number>();
  for (const skip of coverage.skipped) counts.set(WHY[skip.why], (counts.get(WHY[skip.why]) ?? 0) + 1);
  if (counts.size === 0) return "";
  return `Not read: ${[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([why, count]) => `${count}, ${why}`).join("; ")}.`;
}

// Who reviewed, said where a review on the owner's own model appears.
export const localSaid = (review: Pick<Review, "local">) => (review.local === undefined ? null : `Reviewed by ${review.local.model} on the owner's machine.`);
