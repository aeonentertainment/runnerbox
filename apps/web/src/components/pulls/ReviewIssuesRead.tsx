import type { Review } from "@runnerbox/contracts";

const RELATION = { closes: "which it closes", "part-of": "which it's part of" } as const;

// Which issues a finished review checked its pull request against, or why it couldn't read them, in
// the server's words. Nothing when the pull request named none, or reading issues was off.
export function ReviewIssuesRead({ review }: { review: Review }) {
  if (review.issues === undefined) return null;
  const { read, problem } = review.issues;
  return <p className="max-w-[72ch] text-muted-foreground text-xs">{problem ?? `Checked against ${read.map(({ number, relation }) => `#${number}, ${RELATION[relation]}`).join("; ")}.`}</p>;
}
