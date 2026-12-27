import type { ReviewFinding } from "@runnerbox/contracts";
import { plainReplacement } from "./plainReplacement.ts";

// GitHub stops honouring a fence somewhere past 250 backticks. A suggestion's code is committed as
// it is, so it can't be cut with a gap as the comment's excerpts are: one with a run this long isn't
// suggested.
const LONGEST_RUN = 100;

// A finding's replacement as a GitHub suggestion block, which a person can commit from the pull
// request with a press. GitHub puts it in place of every line its comment covers, so it's made
// only when the comment covers exactly the lines the replacement is for, at the commit reviewed.
// The code goes in unchanged, since it's what gets committed, in a fence longer than any run of
// backticks in it; plainReplacement drops one with characters that don't show, here too.
export function suggestedFix(finding: ReviewFinding, anchor: { readonly start_line?: number; readonly line: number }) {
  const code = plainReplacement(finding.replacement);
  if (code === undefined || finding.commit !== undefined) return null;
  if ((anchor.start_line ?? anchor.line) !== finding.startLine || anchor.line !== finding.endLine) return null;
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((run) => run[0].length));
  if (longest >= LONGEST_RUN) return null;
  const fence = "`".repeat(longest + 1);
  return `${fence}suggestion\n${code}\n${fence}`;
}
