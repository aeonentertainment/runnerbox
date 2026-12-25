import { useState } from "react";
import { type Answer, keptAnswer } from "../lib/keptAnswer.ts";

// An answer whose key changes with the page, such as its range, keeping the last key's data on
// screen while the new key's loads. `owner` is whose answer it is, such as a machine: another
// owner's data is never kept on screen for this one.
export function useKept<A>(answer: Answer<A>, owner?: string) {
  const [kept, setKept] = useState({ data: answer.data, owner });
  const mine = kept.owner === owner ? kept.data : undefined;
  if (kept.owner !== owner || (answer.data !== undefined && answer.data !== mine)) setKept({ data: answer.data ?? mine, owner });
  return keptAnswer(answer, answer.data ?? mine);
}
