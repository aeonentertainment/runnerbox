import type { CiSummary } from "@runnerbox/contracts";

type Answer = { readonly environmentId: string; readonly canAnswer: boolean; readonly data: CiSummary | undefined; readonly isError: boolean };

// Speed and cost's layout, from every shown machine's summary of the repository: decided once each
// machine that can answer has (or failed), never waiting on one that's offline or on an older
// server, nor past `waitOver`. The machine layout when any summary held, a disconnected machine's
// last one included, says a runnerbox runner took the repository's jobs or `up` runs there, or
// when the active machine has no summary to lead with.
export function speedLayout(answers: ReadonlyArray<Answer>, activeId: string, waitOver: boolean) {
  const able = answers.filter((answer) => answer.canAnswer);
  const decided = waitOver || able.every((answer) => answer.data !== undefined || answer.isError);
  const active = answers.find((answer) => answer.environmentId === activeId)?.data;
  const own = active === undefined || answers.some((answer) => answer.data?.ownMachine === true || answer.data?.upRunning === true);
  return { decided, own };
}
