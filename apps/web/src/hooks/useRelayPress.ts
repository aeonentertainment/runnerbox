import { useState } from "react";
import type { RelayPress } from "../lib/relaySignIn.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { connectStatusAtom } from "../state/connect.ts";

// A Connect sign-in's state: whether the relay field is open, whether a sign-in is under way in the
// browser, and why the last one failed. A sign-in that works asks for the new status, which then
// lists the linked environments. Signing in or out starts it afresh, so no old error comes back.
export function useRelayPress(signedIn: boolean) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState(signedIn);
  if (seen !== signedIn) {
    setSeen(signedIn);
    setAsking(false);
    setError(null);
  }
  const press = (action: RelayPress) => {
    if (action.kind === "open-field") return setAsking(true);
    setError(null);
    setBusy(true);
    action
      .run()
      .then(
        () => appAtomRegistry.refresh(connectStatusAtom),
        (failure: unknown) => setError(failure instanceof Error ? failure.message : "That didn't work."),
      )
      .finally(() => setBusy(false));
  };
  return { asking, busy, error, press, close: () => setAsking(false) };
}
