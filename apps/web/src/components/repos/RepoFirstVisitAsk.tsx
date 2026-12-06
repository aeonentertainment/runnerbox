import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { type ComponentProps, useEffect, useState } from "react";
import { recentPullsAtom } from "../../state/recentPulls.ts";
import { RepoFirstVisit } from "./RepoFirstVisit.tsx";

// The server answers within 5 seconds. Past this the dialog opens without an answer, as when the
// connection dropped; timed here, from mounting, since the ask restarts whenever the connection changes.
const WAIT_MS = 8_000;

// Asks the server once how active each repository was lately, then opens the first-visit dialog
// with the answer, or with none. Mounted only while the page is about to ask which to review.
export function RepoFirstVisitAsk({ environmentId, ...dialog }: Omit<ComponentProps<typeof RepoFirstVisit>, "answer"> & { environmentId: string }) {
  const recent = useAtomValue(recentPullsAtom(environmentId));
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setGaveUp(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  // The dialog keeps the rows it opened with, so an answer arriving later changes nothing.
  if (AsyncResult.isSuccess(recent)) return <RepoFirstVisit {...dialog} answer={recent.value} />;
  return gaveUp ? <RepoFirstVisit {...dialog} answer={null} /> : null;
}
