import type { Review, ReviewsView } from "@runnerbox/contracts";

// Whether a finished review is still to say how its posting went: its repository posts, and a local
// model's only once the owner turned that on, but neither a comment nor why there's none is
// recorded yet. The server records that a moment after the review is done.
export function awaitsPosting(review: Review | undefined, view: Pick<ReviewsView, "repos" | "localPosting"> | undefined) {
  if (review?.state !== "done" || review.comment !== undefined || review.commentProblem !== undefined || view === undefined) return false;
  const posts = view.repos.some((each) => each.repo === review.repo && each.post === true);
  return posts && (review.local === undefined || view.localPosting === true);
}
