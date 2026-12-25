import type { Review, ReviewCoverage } from "./reviews.ts";

// What a local model's review says, in the same words on GitHub, in the status and in the app. It
// gives findings, never an all-clear (`mayClear`).

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const NOTHING_FOUND_LOCALLY = "Found nothing. A local model misses bugs, so this isn't an all-clear.";

// A change with nothing a local model reads, as one that only deletes a file.
export const NOTHING_TO_READ = "Nothing in this change to read.";

export const localResult = (review: Pick<Review, "findings" | "coverage">) =>
  review.findings.length > 0 ? `Found ${review.findings.length}.` : review.coverage?.parts === 0 ? NOTHING_TO_READ : NOTHING_FOUND_LOCALLY;

// What it didn't read or settle, as one line, or null when it read and settled everything.
export function coverageLine(coverage: ReviewCoverage) {
  const parts = [coverage.read < coverage.parts ? `Read ${coverage.read} of ${plural(coverage.parts, "part", "parts")}` : null, coverage.unsettled > 0 ? `${plural(coverage.unsettled, "suspected bug", "suspected bugs")} not settled` : null].filter((each) => each !== null);
  return parts.length === 0 ? null : `${parts.join(", ")}.`;
}
