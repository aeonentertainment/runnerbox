import type { HostedSession } from "./hostedSession.ts";

// What the hosted page uses of a loaded Clerk. The real one fits it, and tests stand in for it.
export type BridgedClerk = {
  readonly session: { readonly status: string; readonly getToken: (options: { template: string }) => Promise<string | null> } | null | undefined;
  readonly organization: { readonly name: string } | null | undefined;
  readonly addListener: (listener: () => void) => () => void;
  readonly signOut: () => Promise<void>;
};

// Keeps the hosted platform's session in step with Clerk's. Only an active session counts: one
// with a task left, such as choosing an organization, isn't signed in yet, and the relay refuses
// its tokens. Each relay call asks Clerk for a token from `template`, and Clerk hands back the one
// it holds until shortly before it expires, then a fresh one, so the page never keeps its own.
// A session Clerk loses (it expired, was revoked, or another tab signed out) calls `onLost`, which
// ends the hosted session. A sign-out started in the page clears this first, so it isn't lost twice.
// Clerk drops its session from memory before it asks its server to end it, so only the sign-out's
// own answer says whether it did. One that fails calls `onSignOutFailed(true)`: the session is still
// live in this browser's cookies, and the page uses none of it until a sign-out succeeds or the page
// reloads. Returns the sign-out, to try again.
export function bridgeClerkSession(input: {
  clerk: BridgedClerk;
  template: string;
  setSession: (session: HostedSession | null) => void;
  onSignedIn: () => void;
  onLost: () => void;
  // The active organization's name, or null for the person's own; on every change Clerk reports.
  onOrganization: (name: string | null) => void;
  onSignOutFailed: (failed: boolean) => void;
}) {
  const { clerk, template, setSession } = input;
  let signedIn = false;
  // Set from the page's sign-out until Clerk confirms it: whatever Clerk reports meanwhile is ignored.
  let leaving = false;
  const session: HostedSession = {
    getToken: async () => (clerk.session?.status === "active" ? clerk.session.getToken({ template }) : null),
    signOut: async () => {
      signedIn = false;
      leaving = true;
      setSession(null);
      try {
        await clerk.signOut();
      } catch (failure) {
        input.onSignOutFailed(true);
        throw failure;
      }
      leaving = false;
      input.onSignOutFailed(false);
    },
  };
  const sync = () => {
    if (leaving) return;
    const active = clerk.session?.status === "active";
    input.onOrganization(active ? (clerk.organization?.name ?? null) : null);
    if (active === signedIn) return;
    signedIn = active;
    setSession(active ? session : null);
    if (active) input.onSignedIn();
    else input.onLost();
  };
  sync();
  clerk.addListener(sync);
  return session.signOut;
}
