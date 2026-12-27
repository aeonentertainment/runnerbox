import type { ReviewFinding } from "@runnerbox/contracts";

// Each finding marked with the repositories in `ids` as well as its own marks: what a review that
// read them, or was shown findings from them, found or dismissed. Unchanged with no ids.
export function markLinked(findings: ReadonlyArray<ReviewFinding>, ids: ReadonlyArray<number>): ReadonlyArray<ReviewFinding> {
  if (ids.length === 0) return findings;
  return findings.map((finding) => ({ ...finding, linkedFrom: [...new Set([...(finding.linkedFrom ?? []), ...ids])] }));
}
