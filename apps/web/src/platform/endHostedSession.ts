import type { ClientPlatform, ClientRuntime } from "@runnerbox/client-runtime";

// Signing out of the hosted app: every connection closed and its environment forgotten, and what
// the app's own stores kept about those machines, then the platform's proof keys and Clerk
// session. Everything in the page is cleared before Clerk is asked, so a failed sign-out still
// leaves the next person in this browser none of it; the failure is thrown after.
export async function endHostedSession(input: { runtime: ClientRuntime; platform: ClientPlatform; clearStores: () => void }) {
  const { runtime, platform, clearStores } = input;
  const removed = await Promise.allSettled(runtime.store.getState().environments.map((environment) => runtime.remove(environment.environmentId)));
  clearStores();
  const signedOut = await Promise.allSettled([platform.connect?.signOut()]);
  const failed = [...removed, ...signedOut].find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}
