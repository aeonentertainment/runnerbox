import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ComponentProps } from "react";
import { recentPullsAtom } from "../../state/recentPulls.ts";
import { RepoFirstVisit } from "./RepoFirstVisit.tsx";

// Asks the server once how active each repository was lately, then opens the first-visit dialog
// with the answer, or with none. Mounted only while the page is about to ask which to review.
export function RepoFirstVisitAsk({ environmentId, ...dialog }: Omit<ComponentProps<typeof RepoFirstVisit>, "answer"> & { environmentId: string }) {
  const recent = useAtomValue(recentPullsAtom(environmentId));
  return AsyncResult.isSuccess(recent) ? <RepoFirstVisit {...dialog} answer={recent.value} /> : null;
}
