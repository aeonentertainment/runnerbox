import type { Review, ReviewSummary } from "@runnerbox/contracts";

// A review as a row in the list shows it.
export const summaryOf = (review: Review): ReviewSummary => ({
  id: review.id,
  state: review.state,
  headSha: review.headSha,
  startedAt: review.startedAt,
  finishedAt: review.finishedAt,
  score: review.score,
  impact: review.impact,
  p1: review.findings.filter((finding) => finding.priority === "P1").length,
  p2: review.findings.filter((finding) => finding.priority === "P2").length,
  ...(review.coverage === undefined ? {} : { coverage: review.coverage }),
});
