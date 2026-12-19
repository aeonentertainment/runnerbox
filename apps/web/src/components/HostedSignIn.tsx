import { useStore } from "zustand";
import { hostedSignIn } from "../platform/hostedSignIn.ts";
import { Button } from "./ui/button.tsx";

const UNAVAILABLE = {
  "not-set-up": "This app's relay doesn't take sign-ins from this page.",
  mismatched: "This app's relay gave sign-in settings that don't match it, so sign-in is off.",
  "timed-out": "The relay didn't answer.",
  failed: "Sign-in couldn't load.",
} as const;

// Runnerbox Connect's Sign in on the hosted page: a button that opens Clerk's own sign-in window.
// Nothing where the page has no relay to sign in to.
export function HostedSignIn() {
  const state = useStore(hostedSignIn);
  if (state.phase === "off") return null;
  if (state.phase === "unavailable") {
    return (
      <div className="flex flex-wrap items-center gap-x-3">
        <p className="text-muted-foreground">{UNAVAILABLE[state.reason]}</p>
        {state.retry ? (
          <Button variant="outline" size="sm" onClick={state.retry}>
            Try again
          </Button>
        ) : null}
      </div>
    );
  }
  // Until Clerk answers the page's sign-out, its session may still be live, so there's no Sign in.
  if (state.phase === "ready" && state.signOut === "pending") return <p className="text-muted-foreground">Signing out</p>;
  if (state.phase === "ready" && state.signOut === "failed") {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <p className="text-destructive">Clerk didn't confirm the sign-out. This browser may still be signed in, and a reload would sign it back in.</p>
        <Button variant="outline" size="sm" onClick={() => void state.retrySignOut().catch(() => undefined)}>
          Sign out again
        </Button>
      </div>
    );
  }
  return (
    <div>
      <Button size="sm" disabled={state.phase === "loading"} onClick={state.phase === "ready" ? state.openSignIn : undefined}>
        Sign in
      </Button>
    </div>
  );
}
