import type { HostedSession } from "./hostedSession.ts";

// What the hosted page uses of a loaded Clerk. The real one fits it, and tests stand in for it.
// `client` is what Clerk last heard from its server about this browser's sign-ins.
export type BridgedClerk = {
  readonly session:
    | {
        readonly status: string;
        readonly getToken: (options: { template: string }) => Promise<string | null>;
        readonly checkAuthorization: (params: { permission: typeof MANAGE_BILLING }) => boolean;
      }
    | null
    | undefined;
  readonly organization: { readonly id: string; readonly name: string } | null | undefined;
  readonly client: { readonly signedInSessions: ReadonlyArray<unknown> } | null | undefined;
  readonly addListener: (listener: () => void) => () => void;
  readonly signOut: (options: { redirectUrl: string }) => Promise<void>;
};

// Clerk's own permission for an organization's plans and payment, which its Billing tab checks.
const MANAGE_BILLING = "org:sys_billing:manage";

// The organization Clerk has active, and whether the person may change its plan.
export type ActiveOrganization = { readonly id: string; readonly name: string; readonly managesBilling: boolean };

// Where the page's own sign-out is: none under way, waiting on Clerk, or not confirmed by it.
export type SignOutProgress = "idle" | "pending" | "failed";

// How long the page waits for Clerk to answer a sign-out before counting it as failed.
export const SIGN_OUT_LIMIT_MS = 15_000;

const withinLimit = (signOut: Promise<void>) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DOMException("Clerk didn't answer the sign-out in time.", "TimeoutError")), SIGN_OUT_LIMIT_MS);
    signOut.then(resolve, reject).finally(() => clearTimeout(timer));
  });

// Keeps the hosted platform's session in step with Clerk's. Only an active session counts: one
// with a task left, such as choosing an organization, isn't signed in yet, and the relay refuses
// its tokens. Each relay call asks Clerk for a token from `template`, and Clerk hands back the one
// it holds until shortly before it expires, then a fresh one, so the page never keeps its own.
// A session Clerk loses (it expired, was revoked, or another tab signed out) calls `onLost`, which
// ends the hosted session. A sign-out started in the page clears this first, so it isn't lost twice.
// Clerk drops its session from memory before it asks its server to end it, and resolves a sign-out
// it couldn't send while offline, so only its client, updated from the server's answer, says the
// session ended. A sign-out without that answer within the limit reports "failed": the session is
// still live in this browser's cookies, and the page uses none of it until a sign-out succeeds or
// the page reloads. `page` is where Clerk leaves the tab after a sign-out. Returns the sign-out, to
// try again.
export function bridgeClerkSession(input: {
  clerk: BridgedClerk;
  template: string;
  page: () => string;
  setSession: (session: HostedSession | null) => void;
  onSignedIn: () => void;
  onLost: () => void;
  // The active organization, or null for the person's own, each time it changes. Every relay call
  // names its owner, so switching it changes what the page shows, not whom it acts for.
  onOrganization: (organization: ActiveOrganization | null) => void;
  onSignOut: (progress: SignOutProgress) => void;
}) {
  const { clerk, template, setSession } = input;
  let signedIn = false;
  // Set from the page's sign-out until Clerk confirms it: whatever Clerk reports meanwhile is ignored.
  let leaving = false;
  let reported: string | undefined;
  const session: HostedSession = {
    getToken: async () => (clerk.session?.status === "active" ? clerk.session.getToken({ template }) : null),
    signOut: async () => {
      signedIn = false;
      leaving = true;
      setSession(null);
      input.onSignOut("pending");
      try {
        await withinLimit(clerk.signOut({ redirectUrl: input.page() }));
        if (clerk.client?.signedInSessions.length !== 0) throw new Error("Clerk didn't confirm the sign-out.");
      } catch (failure) {
        input.onSignOut("failed");
        throw failure;
      }
      leaving = false;
      input.onSignOut("idle");
    },
  };
  const sync = () => {
    if (leaving) return;
    const active = clerk.session?.status === "active";
    const { organization } = clerk;
    const current = active && clerk.session && organization ? { id: organization.id, name: organization.name, managesBilling: clerk.session.checkAuthorization({ permission: MANAGE_BILLING }) } : null;
    // Clerk calls listeners on any change, so only a different organization or permission is passed on.
    const key = JSON.stringify(current);
    if (key !== reported) {
      reported = key;
      input.onOrganization(current);
    }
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
