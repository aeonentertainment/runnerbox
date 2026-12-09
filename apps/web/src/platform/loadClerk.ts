import { Clerk } from "@clerk/clerk-js";
import { ui } from "@clerk/ui";
import { clerkAppearance } from "../components/clerk/clerkAppearance.ts";
import { currentPage } from "./currentPage.ts";
import type { LoadedClerk } from "./hostedSignIn.ts";

// The one module that imports Clerk's code; its appearance takes only Clerk's types. `main.tsx`
// loads it with `import()` only once the hosted page's relay gives a publishable key, so the
// desktop app's page, which isn't a secure context, and a pairing-only deploy never run it. Clerk's
// script and its UI are bundled: nothing comes from Clerk's CDN. The outside scripts are Cloudflare
// Turnstile, which Clerk's sign-up adds, and Stripe.js, which Clerk's checkout loads when it opens.

// Clerk's navigation goes through the app's router, so finishing a sign-in doesn't reload the page.
// Its sign-in and sign-up pages are the one the page loaded on, the page a provider returns to: a
// return Clerk can't finish (a stale or repeated `#/sso-callback`) goes back to it, without the
// hash, rather than to the instance's Account Portal. Every URL it's given is `currentPage`'s.
export async function loadClerk(publishableKey: string, history: { push: (to: string) => void; replace: (to: string) => void }): Promise<LoadedClerk> {
  const clerk = new Clerk(publishableKey);
  const page = currentPage();
  await clerk.load({ ui, appearance: clerkAppearance, telemetry: false, routerPush: history.push, routerReplace: history.replace, signInUrl: page, signUpUrl: page });
  return {
    clerk,
    // Hash routing keeps Clerk's steps, and its return from a provider, on the page it started on,
    // which it comes back to when it's done. Signing up, where the instance allows it, stays there too.
    mountSignIn: (node) => {
      const here = currentPage();
      clerk.mountSignIn(node, { withSignUp: true, fallbackRedirectUrl: here, signUpFallbackRedirectUrl: here });
      return () => clerk.unmountSignIn(node);
    },
    // Creating or leaving an organization stays on this page too, rather than going where the
    // instance's settings point.
    mountOrganizationSwitcher: (node) => {
      const here = currentPage();
      clerk.mountOrganizationSwitcher(node, { afterCreateOrganizationUrl: here, afterLeaveOrganizationUrl: here });
      return () => clerk.unmountOrganizationSwitcher(node);
    },
    openAccount: (tab, onClosed) => clerk.openUserProfile({ ...(tab === "billing" ? { __experimental_startPath: "/billing" } : {}), ...closeWatch(onClosed) }),
    // Clerk's organization window shows the active organization, so the one asked for goes first.
    openOrganizationBilling: async (organizationId, onClosed) => {
      if (clerk.organization?.id !== organizationId) await clerk.setActive({ organization: organizationId });
      clerk.openOrganizationProfile({ __experimental_startPath: "/organization-billing", ...closeWatch(onClosed) });
    },
    // A sign-out leaves the tab where it was, not on Clerk's default of `/`.
    page: currentPage,
  };
}

// Clerk's profile windows take no close callback, so each one this app opens renders into a node of
// its own, which Clerk empties as the window closes. The watch ends there. `getContainer` is in
// Clerk's `Clerk` interface for these windows, though its class's own types leave it out.
function closeWatch(onClosed: () => void) {
  const node = document.body.appendChild(document.createElement("div"));
  const watch = new MutationObserver(() => {
    if (node.childElementCount > 0) return;
    watch.disconnect();
    node.remove();
    onClosed();
  });
  watch.observe(node, { childList: true });
  return { getContainer: () => node };
}
