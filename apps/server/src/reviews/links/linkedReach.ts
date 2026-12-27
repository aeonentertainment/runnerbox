import type { Review } from "@runnerbox/contracts";

type Reach = ReadonlyArray<{ readonly id: number; readonly name?: string }>;

// The linked repositories that weren't public whose code a review's own words, its summary, flow and
// verdict, may hold: those it opened, by ID and the name it read them under, and those it was shown
// earlier findings from (its mark). A review whose own reach may not be shown posts nothing.
export function ownReachOf(review: Pick<Review, "linked" | "linkedFrom">): Reach {
  const opened = (review.linked ?? []).flatMap((each) => (each.public === false && each.id !== undefined ? [{ id: each.id, name: each.repo }] : []));
  const ids = new Set(opened.map((each) => each.id));
  return [...opened, ...[...new Set(review.linkedFrom ?? [])].filter((id) => !ids.has(id)).map((id) => ({ id }))];
}

// Its own reach, and that of every finding it lists, open, carried, fixed or dismissed, since its
// comment names each. What the review says may reach GitHub only while ReviewLinks.allowedNow says
// each of these still may, or once the findings that can't are left out (leaveOut.ts).
export function linkedReachOf(review: Pick<Review, "linked" | "linkedFrom" | "findings" | "carried" | "fixed" | "dismissed">): Reach {
  const own = ownReachOf(review);
  const listed = [...review.findings, ...(review.carried ?? []), ...(review.fixed ?? []), ...(review.dismissed ?? [])];
  const ids = new Set(own.map((each) => each.id));
  return [...own, ...[...new Set(listed.flatMap((finding) => finding.linkedFrom ?? []))].filter((id) => !ids.has(id)).map((id) => ({ id }))];
}
