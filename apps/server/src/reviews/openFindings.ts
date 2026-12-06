import type { ReviewFinding } from "@runnerbox/contracts";
import { earlierId } from "./reviewPrompt.ts";

// A finding as the pull request's record of findings left on its lines knows it.
export const findingKey = (finding: Pick<ReviewFinding, "priority" | "path" | "title">) => `${finding.priority}\n${finding.path}\n${finding.title}`;

// A review's open findings: the earlier ones, open before it, that the reviewer didn't name in
// `named` as no longer holding, then what it found. One it found again under the same key is the
// same finding, kept once, as it reads now, and open whatever `named` says.
export function openFindings(earlier: ReadonlyArray<ReviewFinding>, found: ReadonlyArray<ReviewFinding>, named: ReadonlyArray<string>) {
  const gone = new Set(named);
  const again = new Set(found.map(findingKey));
  const fixed = earlier.filter((finding, index) => gone.has(earlierId(index)) && !again.has(findingKey(finding)));
  const carried = earlier.filter((finding, index) => !gone.has(earlierId(index)) && !again.has(findingKey(finding)));
  return { findings: [...carried, ...found], fixed };
}
