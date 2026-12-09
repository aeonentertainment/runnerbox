import type { RelayConfig } from "@runnerbox/contracts";
import { createStore } from "zustand/vanilla";
import type { PlatformChoice } from "./choosePlatform.ts";
import { type ActiveOrganization, type BridgedClerk, bridgeClerkSession, type SignOutProgress } from "./clerkBridge.ts";
import { setHostedSession } from "./hostedSession.ts";
import { webSignInSettings } from "./webSignInSettings.ts";

// Clerk once loaded; its sign-in and organization switcher, each mounted into a node until the
// returned function unmounts it; its account window, on its Billing tab for "billing", and the
// active organization's window on its Billing tab; and the page the tab is on, where a sign-out
// leaves it.
export type LoadedClerk = {
  readonly clerk: BridgedClerk;
  readonly mountSignIn: (node: HTMLDivElement) => () => void;
  readonly mountOrganizationSwitcher: (node: HTMLDivElement) => () => void;
  readonly openAccount: (tab?: "billing") => void;
  readonly openOrganizationBilling: () => void;
  readonly page: () => string;
};

// The hosted page's sign-in to Runnerbox Connect. Off wherever there's no relay to sign in to: the
// desktop app, the dev server and a pairing-only deploy. Unavailable when the relay takes no
// sign-ins from this page (it has no publishable key or template to give), its settings don't
// agree, it didn't answer in time, or Clerk didn't load; `retry` starts again where that can help.
// Ready, `signOut` says whether the page's sign-out is waiting on Clerk or wasn't confirmed by it,
// so this browser may still be signed in to Clerk; it lives here, beyond the remount a sign-out causes.
export type HostedSignIn =
  | { readonly phase: "off" | "loading" }
  | { readonly phase: "unavailable"; readonly reason: "not-set-up" | "mismatched" | "timed-out" | "failed"; readonly retry?: () => void }
  | {
      readonly phase: "ready";
      readonly mountSignIn: LoadedClerk["mountSignIn"];
      readonly mountOrganizationSwitcher: LoadedClerk["mountOrganizationSwitcher"];
      readonly openAccount: LoadedClerk["openAccount"];
      readonly openOrganizationBilling: LoadedClerk["openOrganizationBilling"];
      readonly organization: ActiveOrganization | null;
      readonly signOut: SignOutProgress;
      readonly retrySignOut: () => Promise<void>;
    };

export const hostedSignIn = createStore<HostedSignIn>(() => ({ phase: "off" }));

type Ready = Extract<HostedSignIn, { phase: "ready" }>;

const setWhenReady = <K extends "organization" | "signOut">(key: K, value: Ready[K]) =>
  hostedSignIn.setState((state) => (state.phase === "ready" && state[key] !== value ? { ...state, [key]: value } : state));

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
): Promise<void> {
  const { relayUrl } = choice;
  if (choice.kind !== "hosted" || relayUrl === undefined) return;
  const retry = () => void startHostedSignIn(choice, deps);
  hostedSignIn.setState({ phase: "loading" }, true);
  try {
    const settings = webSignInSettings(await deps.readConfig(relayUrl), relayUrl);
    if (typeof settings === "string") return hostedSignIn.setState({ phase: "unavailable", reason: settings }, true);
    const { clerk, page, ...ui } = await deps.loadClerk(settings.publishableKey);
    // The bridge reports the organization as it starts, so the page is ready before it.
    hostedSignIn.setState({ phase: "ready", ...ui, organization: null, signOut: "idle", retrySignOut: () => signOut() }, true);
    const signOut = bridgeClerkSession({
      clerk,
      template: settings.template,
      page,
      setSession: setHostedSession,
      onSignedIn: deps.onSignedIn,
      onLost: deps.onLost,
      onOrganization: (organization) => setWhenReady("organization", organization),
      onSignOut: (progress) => setWhenReady("signOut", progress),
    });
  } catch (failure) {
    hostedSignIn.setState({ phase: "unavailable", reason: failure instanceof Error && failure.name === "TimeoutError" ? "timed-out" : "failed", retry }, true);
  }
}
