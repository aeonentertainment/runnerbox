import type { RelayPress } from "../lib/relaySignIn.ts";
import { Button } from "./ui/button.tsx";

// Where a one-press Sign in goes, shown beside it so the person sees the relay the build chose,
// with the way to name another. A long host breaks rather than running past the row.
export function DefaultRelay({ relay, useAnother, press }: { relay: string; useAnother: RelayPress; press: (action: RelayPress) => void }) {
  return (
    <>
      <span className="min-w-0 break-all text-muted-foreground">at {new URL(relay).host}</span>
      <Button type="button" variant="link" size="sm" className="px-0 text-muted-foreground" onClick={() => press(useAnother)}>
        Use another relay
      </Button>
    </>
  );
}
