import { useState } from "react";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

// Signs in to Runnerbox Connect at the relay the person names, where the platform can (the desktop
// app). A new status then asks for the linked environments.
export function RelaySignInForm({ signIn, autoFocus }: { signIn: (relayUrl: string) => Promise<void>; autoFocus?: boolean }) {
  const [relayUrl, setRelayUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <form
        className="flex items-center gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          signIn(relayUrl.trim()).then(
            () => appAtomRegistry.refresh(connectStatusAtom),
            (failure: unknown) => setError(failure instanceof Error ? failure.message : "That didn't work."),
          );
        }}
      >
        <Input className="w-80" value={relayUrl} placeholder="https://relay.example.com" autoFocus={autoFocus} onChange={(event) => setRelayUrl(event.target.value)} />
        <Button type="submit" variant="secondary">Sign in</Button>
      </form>
      {error ? <p className="pt-1 text-destructive">{error}</p> : null}
    </>
  );
}
