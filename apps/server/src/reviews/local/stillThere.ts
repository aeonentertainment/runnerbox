import type { ReviewFinding } from "@runnerbox/contracts";
import { type CodeReader, squash } from "./code.ts";

// Whether an earlier finding may still apply, as far as a review that doesn't check earlier
// findings can tell: any line of the code it quoted is still in its file at the head, looked for
// where the change renamed the file to. It closes only once none is. One that quoted nothing
// can't be told, and stays.
export async function stillThere(code: CodeReader, finding: ReviewFinding, renames: ReadonlyMap<string, string>, signal: AbortSignal) {
  const lines = finding.code.map((line) => squash(line.text)).filter((text) => text !== "");
  if (lines.length === 0) return true;
  const file = await code.whole(renames.get(finding.path) ?? finding.path, signal);
  if (file === null) return false;
  const now = new Set(file.split("\n").map(squash));
  return lines.some((line) => now.has(line));
}
