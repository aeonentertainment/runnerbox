import type { Review, ReviewCoverage } from "./reviews.ts";

// What a local model's review says, in the same words on GitHub, in the status and in the app. It
// gives findings, never an all-clear (`mayClear`).

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const NOTHING_FOUND_LOCALLY = "Found nothing. A local model misses bugs, so this isn't an all-clear.";

// A change with nothing a local model reads, as one that only deletes a file.
export const NOTHING_TO_READ = "Nothing in this change to read.";

export const localResult = (review: Pick<Review, "findings" | "coverage">) =>
  review.findings.length > 0 ? `Found ${review.findings.length}.` : review.coverage?.parts === 0 ? NOTHING_TO_READ : NOTHING_FOUND_LOCALLY;

// The most unread files a review names; the rest are counted.
export const UNREAD_NAMED = 3;

const listed = (items: ReadonlyArray<string>) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

function unreadWords(coverage: ReviewCoverage, name: (path: string) => string) {
  if (coverage.read >= coverage.parts) return null;
  if (coverage.unread === undefined || coverage.unread.named.length === 0) return `Read ${coverage.read} of ${plural(coverage.parts, "part", "parts")}.`;
  const { files, named } = coverage.unread;
  const more = files - named.length;
  return `Didn't read ${listed([...named.map(({ path, whole }) => (whole ? name(path) : `part of ${name(path)}`)), ...(more > 0 ? [plural(more, "more file", "more files")] : [])])}.`;
}

// What it didn't read or settle, in a sentence or two, or null when it read and settled everything.
// `name` makes a path safe where the words go, such as Markdown.
export function coverageLine(coverage: ReviewCoverage, name: (path: string) => string = (path) => path) {
  const said = [unreadWords(coverage, name), coverage.unsettled > 0 ? `${plural(coverage.unsettled, "suspected bug", "suspected bugs")} not settled.` : null].filter((each) => each !== null);
  return said.length === 0 ? null : said.join(" ");
}
