import { useState } from "react";
import type { RelayPress } from "../lib/relaySignIn.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

// Signs in to Runnerbox Connect at the relay the person names, where the platform can (the desktop
// app). `onCancel`, where there's a Sign in button to go back to, closes the field.
export function RelaySignInForm({
  signIn,
  press,
  busy,
  autoFocus,
  onCancel,
}: {
  signIn: (relayUrl: string) => Promise<void>;
  press: (action: RelayPress) => void;
  busy: boolean;
  autoFocus?: boolean;
  onCancel?: () => void;
}) {
  const [relayUrl, setRelayUrl] = useState("");
  return (
    <form
      className="flex flex-wrap items-center gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        press({ kind: "sign-in", run: () => signIn(relayUrl.trim()) });
      }}
    >
      <Input className="w-80" value={relayUrl} placeholder="https://relay.example.com" aria-label="Relay address" autoFocus={autoFocus} onChange={(event) => setRelayUrl(event.target.value)} />
      <Button type="submit" variant="secondary" disabled={busy}>
        Sign in
      </Button>
      {onCancel ? (
        <Button type="button" variant="link" size="sm" className="px-0 text-muted-foreground" onClick={onCancel}>
          Cancel
        </Button>
      ) : null}
    </form>
  );
}
