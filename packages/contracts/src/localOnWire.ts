import type { PullReviews, Review, ReviewsView, ReviewSummary } from "./reviews.ts";

// A local model's review crosses the wire under keys of its own (`localReview`, `localReviews`): an
// app from before local reviews would read one as Claude's and could call its pull request safe to
// merge, so it sees none. The server sends with `sent*`, and this app reads with `received*`, which
// puts them back where every other review is.

const newestFirst = (reviews: ReadonlyArray<Review>) => reviews.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
const under = (review: ReviewSummary | undefined) => (review === undefined ? {} : review.local === true ? { localReview: review } : { review });

const sentPull = <P extends { readonly review?: ReviewSummary }>({ review, ...rest }: P) => ({ ...rest, ...under(review) });
const receivedPull = <P extends { readonly review?: ReviewSummary; readonly localReview?: ReviewSummary }>({ localReview, ...rest }: P) => (localReview === undefined ? rest : { ...rest, review: localReview });

export const sentView = (view: ReviewsView): ReviewsView => ({ ...view, pulls: view.pulls.map(sentPull), ...(view.merged === undefined ? {} : { merged: view.merged.map(sentPull) }) });
export const receivedView = (view: ReviewsView): ReviewsView => ({ ...view, pulls: view.pulls.map(receivedPull), ...(view.merged === undefined ? {} : { merged: view.merged.map(receivedPull) }) });

export const sentReviews = ({ reviews, ...rest }: PullReviews): PullReviews => {
  const local = reviews.filter((review) => review.local !== undefined);
  return { ...rest, reviews: reviews.filter((review) => review.local === undefined), ...(local.length === 0 ? {} : { localReviews: local }) };
};
export const receivedReviews = ({ localReviews, ...rest }: PullReviews): PullReviews => (localReviews === undefined ? rest : { ...rest, reviews: newestFirst([...rest.reviews, ...localReviews]) });
