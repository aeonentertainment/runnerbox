import type { ClientPlatform, ClientRuntime } from "@runnerbox/client-runtime";

// Signing out of the hosted app: every connection closed and its environment forgotten, then the
// platform's proof keys and Clerk session, then what the app's own stores kept about those
// machines, so the next person in this browser finds none of it.
export async function endHostedSession(input: { runtime: ClientRuntime; platform: ClientPlatform; clearStores: () => void }) {
  const { runtime, platform, clearStores } = input;
  await Promise.all(runtime.store.getState().environments.map((environment) => runtime.remove(environment.environmentId)));
  await platform.connect?.signOut();
  clearStores();
}
