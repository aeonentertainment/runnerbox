import { useState } from "react";
import type { RelayPress } from "../lib/relaySignIn.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { connectStatusAtom } from "../state/connect.ts";

// A Connect sign-in's state: whether the relay field is open, and why the last sign-in failed. A
// sign-in that works asks for the new status, which then lists the linked environments.
export function useRelayPress() {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const press = (action: RelayPress) => {
    if (action.kind === "open-field") return setAsking(true);
    setError(null);
    action.run().then(
      () => appAtomRegistry.refresh(connectStatusAtom),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : "That didn't work."),
    );
  };
  return { asking, error, press };
}
