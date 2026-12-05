import type { ClientPlatform, ClientRuntime } from "@runnerbox/client-runtime";

// Signing out of the hosted app: every Connect route forgotten, and with it every machine reached
// only that way and its connection, then what the app's own stores kept about machines, then the
// platform's Connect keys and Clerk session. Machines paired by address stay, with their keys.
// Everything in the page is cleared before Clerk is asked, so a failed sign-out still leaves the
// next person in this browser none of Connect's; the failure is thrown after.
export async function endHostedSession(input: { runtime: ClientRuntime; platform: ClientPlatform; clearStores: () => void }) {
  const { runtime, platform, clearStores } = input;
  const relays = new Set(runtime.store.getState().environments.flatMap((environment) => environment.routes.flatMap((route) => (route.kind === "connect" ? [route.relayUrl] : []))));
  // As though each relay now listed nothing, so every route through it goes.
  const forgotten = await Promise.allSettled([...relays].map((relayUrl) => runtime.forgetUnlisted({ environments: [], organizationsUnavailable: false }, relayUrl)));
  clearStores();
  const signedOut = await Promise.allSettled([platform.connect?.signOut()]);
  const failed = [...forgotten, ...signedOut].find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}
