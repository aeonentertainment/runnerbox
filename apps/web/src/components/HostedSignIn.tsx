import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { hostedSignIn, type LoadedClerk } from "../platform/hostedSignIn.ts";
import { Button } from "./ui/button.tsx";

// Clerk's steps live in the URL's hash (#/factor-one, #/sso-callback), so a page that comes back
// from a provider or an email link mid sign-in shows the sign-in again to finish it.
const clerkStep = () => window.location.hash.startsWith("#/");

const UNAVAILABLE = {
  "not-set-up": "This app's relay doesn't take sign-ins from this page.",
  mismatched: "This app's relay gave sign-in settings that don't match it, so sign-in is off.",
  "timed-out": "The relay didn't answer.",
  failed: "Sign-in couldn't load.",
} as const;

// Runnerbox Connect's Sign in on the hosted page: Clerk's own sign-in, opened from a button.
// Nothing where the page has no relay to sign in to.
export function HostedSignIn() {
  const state = useStore(hostedSignIn);
  const [open, setOpen] = useState(clerkStep);
  const [retrying, setRetrying] = useState(false);
  const router = useRouter();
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
  if (state.phase === "ready" && state.signOutFailed) {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <p className="text-destructive">Sign-out didn't reach Clerk. This browser is still signed in, and a reload signs it back in.</p>
        <Button
          variant="outline"
          size="sm"
          disabled={retrying}
          onClick={() => {
            // A failure leaves the message as it is; only the press ends.
            const done = () => setRetrying(false);
            setRetrying(true);
            state.retrySignOut().then(done, done);
          }}
        >
          {retrying ? "Signing out" : "Sign out again"}
        </Button>
      </div>
    );
  }
  if (open && state.phase === "ready") {
    return (
      <div className="flex flex-col items-start gap-1">
        <ClerkSignIn mount={state.mountSignIn} />
        <Button
          variant="link"
          size="sm"
          className="px-0 text-muted-foreground"
          onClick={() => {
            setOpen(false);
            if (clerkStep()) router.history.replace(`${window.location.pathname}${window.location.search}`);
          }}
        >
          Cancel
        </Button>
      </div>
    );
  }
  return (
    <div>
      <Button variant="outline" size="sm" disabled={state.phase === "loading"} onClick={() => setOpen(true)}>
        Sign in
      </Button>
    </div>
  );
}

function ClerkSignIn({ mount }: { mount: LoadedClerk["mountSignIn"] }) {
  const node = useRef<HTMLDivElement>(null);
  useEffect(() => (node.current ? mount(node.current) : undefined), [mount]);
  return <div ref={node} className="w-full" />;
}
