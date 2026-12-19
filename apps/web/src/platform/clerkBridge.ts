import type { HostedSession } from "./hostedSession.ts";

// What the hosted page uses of a loaded Clerk. The real one fits it, and tests stand in for it.
// `client` is what Clerk last heard from its server about this browser's sign-ins.
export type BridgedClerk = {
  readonly session:
    | {
        readonly status: string;
        readonly getToken: (options: { template: string }) => Promise<string | null>;
      }
    | null
    | undefined;
  readonly organization: { readonly id: string; readonly name: string } | null | undefined;
  readonly user: { readonly organizationMemberships: ReadonlyArray<{ readonly organization: { readonly id: string }; readonly permissions: ReadonlyArray<string> }> } | null | undefined;
  readonly client: { readonly signedInSessions: ReadonlyArray<unknown> } | null | undefined;
  readonly addListener: (listener: () => void) => () => void;
  readonly signOut: (options: { redirectUrl: string }) => Promise<void>;
};

// Clerk's own permission for an organization's plans and payment, which its Billing tab checks.
const MANAGE_BILLING = "org:sys_billing:manage";

// What the page shows of the person's organizations in Clerk: the active one, and the ids of those
// whose plan they may change, each read from their membership there.
export type ClerkOrganizations = { readonly active: { readonly id: string; readonly name: string } | null; readonly billing: ReadonlyArray<string> };

const NO_ORGANIZATIONS: ClerkOrganizations = { active: null, billing: [] };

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
// A session Clerk loses (it expired, was revoked, another tab signed out, or Clerk's own account
// button signed out) calls `onLost`, which ends the hosted session. A sign-out started in the page
// clears this first, so it isn't lost twice.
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
  // The person's organizations, each time they change, and none without an active session. Every
  // relay call names its owner, so switching the active one changes what the page shows, not whom
  // it acts for.
  onOrganizations: (organizations: ClerkOrganizations) => void;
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
    const { organization, user } = clerk;
    const current: ClerkOrganizations =
      active && user
        ? {
            active: organization ? { id: organization.id, name: organization.name } : null,
            billing: user.organizationMemberships.filter((membership) => membership.permissions.includes(MANAGE_BILLING)).map((membership) => membership.organization.id),
          }
        : NO_ORGANIZATIONS;
    // Clerk calls listeners on any change, so only a different organization or permission is passed on.
    const key = JSON.stringify(current);
    if (key !== reported) {
      reported = key;
      input.onOrganizations(current);
    }
    if (active === signedIn) return;
    signedIn = active;
    setSession(active ? session : null);
    if (active) return input.onSignedIn();
    input.onLost();
    // Clerk's own account button signs out without the page. Clerk has dropped its session by now,
    // but until its client says none is left its server hasn't ended it, so the page finishes that
    // sign-out and checks it as it does its own. A session with a task left is still Clerk's.
    if (!clerk.session && clerk.client?.signedInSessions.length !== 0) void session.signOut().catch(() => undefined);
  };
  sync();
  clerk.addListener(sync);
  return session.signOut;
}
