import { useAtomValue } from "@effect/atom-react";
import { useStore } from "zustand";
import { answerOf } from "../lib/answer.ts";
import { cn } from "../lib/utils.ts";
import { hostedSignIn } from "../platform/hostedSignIn.ts";
import { connectStatusAtom } from "../state/connect.ts";
import { ClerkMount } from "./ClerkMount.tsx";
import { Button } from "./ui/button.tsx";

// The hosted page's Runnerbox Connect account, wherever the page has a bar: Clerk's own
// organization switcher and account button while signed in, and Sign in while not. Nothing where
// the page has no relay to sign in to, or while a sign-out is under way. `compact` leaves the
// organization as its picture, for a bar with no room for its name, which its menu still gives.
// Clerk takes over the class of the node it mounts into, so the rule is on the row around it, and
// important, since Clerk's own rule for the name sits outside its layer.
export function ConnectAccount({ compact = false }: { compact?: boolean }) {
  const clerk = useStore(hostedSignIn, (state) => (state.phase === "ready" ? state : null));
  const signedIn = answerOf(useAtomValue(connectStatusAtom)).data?.signedIn;
  if (clerk === null || signedIn === undefined || clerk.signOut !== "idle") return null;
  if (!signedIn) {
    return (
      <Button variant="ghost-muted" size="sm" onClick={clerk.openSignIn}>
        Sign in
      </Button>
    );
  }
  return (
    <div className={cn("flex items-center gap-2", compact && "[&_.cl-organizationPreviewTextContainer]:hidden!")}>
      <ClerkMount mount={clerk.mountOrganizationSwitcher} />
      <ClerkMount mount={clerk.mountUserButton} />
    </div>
  );
}
