import { useState } from "react";
import { useRelayPress } from "../hooks/useRelayPress.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

// Signs in to Runnerbox Connect at the relay the person names, where the platform can (the desktop
// app).
export function RelaySignInForm({ signIn, autoFocus }: { signIn: (relayUrl: string) => Promise<void>; autoFocus?: boolean }) {
  const [relayUrl, setRelayUrl] = useState("");
  const { error, press } = useRelayPress();
  return (
    <>
      <form
        className="flex items-center gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          press({ kind: "sign-in", run: () => signIn(relayUrl.trim()) });
        }}
      >
        <Input className="w-80" value={relayUrl} placeholder="https://relay.example.com" aria-label="Relay address" autoFocus={autoFocus} onChange={(event) => setRelayUrl(event.target.value)} />
        <Button type="submit" variant="secondary">Sign in</Button>
      </form>
      {error ? <p className="pt-1 text-destructive">{error}</p> : null}
    </>
  );
}
