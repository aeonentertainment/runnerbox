import type { ReviewFinding } from "@runnerbox/contracts";
import { earlierId } from "./reviewPrompt.ts";

// Which finding it is, as the pull request's record of findings left on its lines knows it: its id
// once a later review reported it again, else its priority, path and title when first reported.
export const findingKey = (finding: Pick<ReviewFinding, "id" | "priority" | "path" | "title">) => finding.id ?? `${finding.priority}\n${finding.path}\n${finding.title}`;

// A review's open findings: the earlier ones, open before it, that the reviewer didn't name in
// `named` as no longer holding, then what it found. One it found again, by naming it in `earlier`
// or under the same key, is the same finding: kept once, as it reads now, under its first key, and
// open whatever `named` says.
export function openFindings(earlier: ReadonlyArray<ReviewFinding>, found: ReadonlyArray<ReviewFinding & { readonly earlier?: string }>, named: ReadonlyArray<string>) {
  const ids = new Map(earlier.map((finding, index) => [earlierId(index), findingKey(finding)]));
  const kept = found.map(({ earlier: was, ...finding }) => {
    const key = was === undefined ? undefined : ids.get(was);
    return key === undefined ? finding : { ...finding, id: key };
  });
  const gone = new Set(named);
  const again = new Set(kept.map(findingKey));
  const fixed = earlier.filter((finding, index) => gone.has(earlierId(index)) && !again.has(findingKey(finding)));
  const carried = earlier.filter((finding, index) => !gone.has(earlierId(index)) && !again.has(findingKey(finding)));
  return { findings: [...carried, ...kept], fixed };
}
