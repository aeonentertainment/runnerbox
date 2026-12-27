import type { Review } from "@runnerbox/contracts";

// The linked repositories that weren't public whose code a review's words may hold: those it opened,
// by ID and the name it read them under, those it was shown earlier findings from (its own mark),
// and those any finding it lists was found in: open, carried, fixed or dismissed, since its comment
// names each. What the review says may reach GitHub only while ReviewLinks.allowedNow says each of
// these still may.
export function linkedReachOf(review: Pick<Review, "linked" | "linkedFrom" | "findings" | "carried" | "fixed" | "dismissed">): ReadonlyArray<{ readonly id: number; readonly name?: string }> {
  const opened = (review.linked ?? []).flatMap((each) => (each.public === false && each.id !== undefined ? [{ id: each.id, name: each.repo }] : []));
  const listed = [...review.findings, ...(review.carried ?? []), ...(review.fixed ?? []), ...(review.dismissed ?? [])];
  const marks = [...(review.linkedFrom ?? []), ...listed.flatMap((finding) => finding.linkedFrom ?? [])];
  const ids = new Set(opened.map((each) => each.id));
  return [...opened, ...[...new Set(marks)].filter((id) => !ids.has(id)).map((id) => ({ id }))];
}
