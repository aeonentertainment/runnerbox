import { coverageComplete, type Review, type ReviewCoverage } from "@runnerbox/contracts";

// What a review that read the change in parts says about how much it did. It may say there's
// nothing to fix, and pass a check, only when it read every part, at least one, and settled every
// suspect. Otherwise it says what it read and what it didn't settle.

export const complete = (review: Pick<Review, "coverage">) => review.coverage === undefined || coverageComplete(review.coverage);

const PART_WHY: Record<ReviewCoverage["skipped"][number]["why"], string> = {
  too_big: "too big to hold in view",
  too_many: "past the most a review reads",
  out_of_time: "the review's time ran out",
  no_answer: "the model gave no answer that could be read",
  context_full: "the model's context was full",
  unreadable: "the file couldn't be read as text",
};
const FILE_WHY: Record<ReviewCoverage["files"][number]["why"], string> = {
  deleted: "deleted",
  binary: "binary",
  unchanged: "only renamed or its mode changed",
  lockfile: "a lockfile or generated file",
  ignored: "left out by the owner's patterns",
};
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function coverageSaid(coverage: ReviewCoverage) {
  const read = coverage.parts === 0 ? "Nothing in the change to read" : coverage.read === coverage.parts ? `Read all ${plural(coverage.parts, "change", "changes")}` : `Read ${coverage.read} of ${plural(coverage.parts, "change", "changes")}`;
  return coverage.unsettled === 0 ? read : `${read}, ${plural(coverage.unsettled, "suspected bug", "suspected bugs")} not settled`;
}

// Why the parts it didn't read weren't, and the files it doesn't read on purpose, as sentences.
export function skippedSaid(coverage: ReviewCoverage) {
  const counted = (whys: ReadonlyArray<string>) => {
    const counts = new Map<string, number>();
    for (const why of whys) counts.set(why, (counts.get(why) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([why, count]) => `${count}, ${why}`).join("; ");
  };
  const parts = coverage.skipped.length === 0 ? "" : `Not read: ${counted(coverage.skipped.map((skip) => PART_WHY[skip.why]))}.`;
  const files = coverage.files.length === 0 ? "" : `Not read on purpose: ${counted(coverage.files.map((file) => FILE_WHY[file.why]))}.`;
  return [parts, files].filter((each) => each !== "").join(" ");
}

// Who reviewed, said where a review on the owner's own model appears.
export const localSaid = (review: Pick<Review, "local">) => (review.local === undefined ? null : `Reviewed by ${review.local.model} on the owner's machine.`);
