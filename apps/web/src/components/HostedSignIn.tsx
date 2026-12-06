import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { hostedSignIn, type LoadedClerk } from "../platform/hostedSignIn.ts";
import { Button } from "./ui/button.tsx";

// Clerk's steps live in the URL's hash (#/factor-one, #/sso-callback), so a page that comes back
// from a provider or an email link mid sign-in shows the sign-in again to finish it.
const clerkStep = () => window.location.hash.startsWith("#/");

// Runnerbox Connect's Sign in on the hosted page: Clerk's own sign-in, opened from a button.
// Nothing where the page has no relay to sign in to.
export function HostedSignIn() {
  const state = useStore(hostedSignIn);
  const [open, setOpen] = useState(clerkStep);
  const router = useRouter();
  if (state.phase === "off") return null;
  if (state.phase === "unavailable") {
    return <p className="text-muted-foreground">{state.reason === "not-set-up" ? "This app's relay doesn't take sign-ins from this page." : "Sign-in couldn't load. Reload to try again."}</p>;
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
