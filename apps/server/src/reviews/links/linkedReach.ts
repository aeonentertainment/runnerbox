import type { Review } from "@runnerbox/contracts";

// The linked repositories that weren't public whose code a review's words may hold: those it opened,
// by ID and the name it read them under, and those its findings, carried ones included, were found
// in reviews that opened. What the review says may reach GitHub only while ReviewLinks.allowedNow
// says each of these still may.
export function linkedReachOf(review: Pick<Review, "linked" | "findings" | "carried">): ReadonlyArray<{ readonly id: number; readonly name?: string }> {
  const opened = (review.linked ?? []).flatMap((each) => (each.public === false && each.id !== undefined ? [{ id: each.id, name: each.repo }] : []));
  const fromFindings = [...review.findings, ...(review.carried ?? [])].flatMap((finding) => finding.linkedFrom ?? []);
  const ids = new Set(opened.map((each) => each.id));
  return [...opened, ...[...new Set(fromFindings)].filter((id) => !ids.has(id)).map((id) => ({ id }))];
}
