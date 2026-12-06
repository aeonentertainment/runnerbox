import type { RelayConfig } from "@runnerbox/contracts";
import { createStore } from "zustand/vanilla";
import type { PlatformChoice } from "./choosePlatform.ts";
import { type BridgedClerk, bridgeClerkSession } from "./clerkBridge.ts";
import { setHostedSession } from "./hostedSession.ts";

// Clerk once loaded, and its sign-in mounted into a node until the returned function unmounts it.
export type LoadedClerk = { readonly clerk: BridgedClerk; readonly mountSignIn: (node: HTMLDivElement) => () => void };

// The hosted page's sign-in to Runnerbox Connect. Off wherever there's no relay to sign in to: the
// desktop app, the dev server and a pairing-only deploy. Unavailable when the relay takes no
// sign-ins from this page (it has no publishable key or template to give) or Clerk didn't load.
export type HostedSignIn =
  | { readonly phase: "off" | "loading" }
  | { readonly phase: "unavailable"; readonly reason: "not-set-up" | "failed" }
  | { readonly phase: "ready"; readonly mountSignIn: LoadedClerk["mountSignIn"]; readonly organization: string | null };

export const hostedSignIn = createStore<HostedSignIn>(() => ({ phase: "off" }));

// Loads Clerk into the hosted page, only where `config.json` names a relay, with the publishable key
// and template the relay gives, and hands its session to the platform. A session restored from an
// earlier visit signs in at once. `loadClerk` is the one way Clerk's code reaches the page.
export async function startHostedSignIn(
  choice: PlatformChoice,
  deps: {
    readConfig: (relayUrl: string) => Promise<RelayConfig>;
    loadClerk: (publishableKey: string) => Promise<LoadedClerk>;
    onSignedIn: () => void;
    // Ends the hosted session, as signing out does.
    onLost: () => void;
  },
) {
  if (choice.kind !== "hosted" || choice.relayUrl === undefined) return;
  hostedSignIn.setState({ phase: "loading" });
  try {
    const { clerkPublishableKey, webJwtTemplate } = await deps.readConfig(choice.relayUrl);
    if (clerkPublishableKey === undefined || webJwtTemplate === undefined) return hostedSignIn.setState({ phase: "unavailable", reason: "not-set-up" });
    const { clerk, mountSignIn } = await deps.loadClerk(clerkPublishableKey);
    hostedSignIn.setState({ phase: "ready", mountSignIn, organization: null });
    bridgeClerkSession({
      clerk,
      template: webJwtTemplate,
      setSession: setHostedSession,
      onSignedIn: deps.onSignedIn,
      onLost: deps.onLost,
      onOrganization: (organization) => hostedSignIn.setState((state) => (state.phase === "ready" && state.organization !== organization ? { ...state, organization } : state)),
    });
  } catch {
    hostedSignIn.setState({ phase: "unavailable", reason: "failed" });
  }
}
