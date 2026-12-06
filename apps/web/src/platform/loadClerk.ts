import { Clerk } from "@clerk/clerk-js";
import { type Appearance, ui } from "@clerk/ui";
import { currentPage } from "./currentPage.ts";
import type { LoadedClerk } from "./hostedSignIn.ts";

// The one module that imports Clerk. `main.tsx` loads it with `import()` only once the hosted
// page's relay gives a publishable key, so the desktop app's page, which isn't a secure context,
// and a pairing-only deploy never run it. Clerk's script and its UI are bundled: nothing comes from
// Clerk's CDN, and the only outside script is Cloudflare Turnstile, which Clerk's sign-up adds.

// Clerk's components in the app's own colors, read from its theme so they follow it, with no card
// around them. Its styles go in the `clerk` layer, which the app's utilities come after.
const APPEARANCE = {
  cssLayerName: "clerk",
  options: { logoPlacement: "none" },
  variables: {
    colorBackground: "var(--background)",
    colorForeground: "var(--foreground)",
    colorMuted: "var(--muted)",
    colorMutedForeground: "var(--muted-foreground)",
    colorPrimary: "var(--primary)",
    colorPrimaryForeground: "var(--primary-foreground)",
    colorInput: "var(--background)",
    colorInputForeground: "var(--foreground)",
    colorNeutral: "var(--foreground)",
    colorDanger: "var(--destructive)",
    colorRing: "color-mix(in srgb, var(--ring), transparent 50%)",
    fontFamily: "inherit",
    borderRadius: "var(--radius)",
  },
  elements: {
    rootBox: "w-full",
    cardBox: "w-full max-w-sm rounded-none border-0 shadow-none",
    card: "gap-6 rounded-none border-0 bg-transparent px-0 py-2 shadow-none",
    header: "items-start text-left",
    headerTitle: "text-base",
    footer: "bg-none bg-transparent px-0",
  },
} satisfies Appearance;

// Clerk's navigation goes through the app's router, so finishing a sign-in doesn't reload the page.
// Its sign-in and sign-up pages are the one the page loaded on, the page a provider returns to: a
// return Clerk can't finish (a stale or repeated `#/sso-callback`) goes back to it, without the
// hash, rather than to the instance's Account Portal. Every URL it's given is `currentPage`'s.
export async function loadClerk(publishableKey: string, history: { push: (to: string) => void; replace: (to: string) => void }): Promise<LoadedClerk> {
  const clerk = new Clerk(publishableKey);
  const page = currentPage();
  await clerk.load({ ui, appearance: APPEARANCE, telemetry: false, routerPush: history.push, routerReplace: history.replace, signInUrl: page, signUpUrl: page });
  return {
    clerk,
    // Hash routing keeps Clerk's steps, and its return from a provider, on the page it started on,
    // which it comes back to when it's done. Signing up, where the instance allows it, stays there too.
    mountSignIn: (node) => {
      const here = currentPage();
      clerk.mountSignIn(node, { withSignUp: true, fallbackRedirectUrl: here, signUpFallbackRedirectUrl: here });
      return () => clerk.unmountSignIn(node);
    },
    // A sign-out leaves the tab where it was, not on Clerk's default of `/`.
    page: currentPage,
  };
}
