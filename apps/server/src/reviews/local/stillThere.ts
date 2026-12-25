import type { ReviewFinding } from "@runnerbox/contracts";
import { type CodeReader, squash } from "./code.ts";

// Whether an earlier finding still applies, as far as a review that doesn't check earlier findings
// can tell: its file and the code it quoted are still at the head. One whose file or code is gone
// is closed; one that quoted nothing can't be told, and stays.
export async function stillThere(code: CodeReader, finding: ReviewFinding, signal: AbortSignal) {
  const quoted = squash(finding.code.map((line) => line.text).join(" "));
  if (quoted === "") return true;
  const file = await code.whole(finding.path, signal);
  return file !== null && squash(file).includes(quoted);
}
