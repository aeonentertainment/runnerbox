import type { ClientPlatform } from "@runnerbox/client-runtime";
import { relayClient } from "@runnerbox/connect/relay";
import { hostedCatalog } from "./hostedCatalog.ts";
import type { HostedSession } from "./hostedSession.ts";
import { proofKeys } from "./proofKeys.ts";

// The web app on a hosted origin. It pairs by address, each session bound to a key it keeps in
// `indexedDb` with that environment. When its deploy names a relay, it also reaches machines
// through it once someone signs in with Clerk in the page; with none it has no Connect at all.
// Connect's keys, routes and sessions live in this page's memory only. (The app's own preferences
// and drafts still sit in local storage.) With no `ssh`, `updates`, `signIn` or `connectSlack`, the
// pages that hide by capability hide SSH routes, app updates, the relay URL field and starting a
// Slack install, which the relay refuses from a browser sign-in.
export function createHostedPlatform(input: { relayUrl: string | undefined; session: HostedSession; indexedDb: IDBFactory; openTabs?: () => BroadcastChannel }): ClientPlatform {
  const catalog = hostedCatalog(input.indexedDb, input.openTabs);
  return input.relayUrl === undefined ? catalog : { ...catalog, connect: hostedConnect(input.relayUrl, input.session) };
}

function hostedConnect(relayUrl: string, session: HostedSession): NonNullable<ClientPlatform["connect"]> {
  const relay = relayClient(relayUrl);
  const keys = proofKeys();
  const token = async () => {
    const current = await session.getToken();
    if (current === null) throw new Error("Sign in to Runnerbox Connect first.");
    return current;
  };
  return {
    requiresRelayPin: true,
    followsRelayList: true,
    status: async () => ({ relayUrl, signedIn: (await session.getToken()) !== null }),
    // The keys go first, so nothing signed after this point can be made.
    signOut: async () => {
      keys.forget();
      await session.signOut();
    },
    environments: async () => relay.linked(await token()),
    owners: async () => relay.owners(await token()),
    linkUsage: async (owner) => relay.linkUsage(await token(), owner),
    alertDestinations: async () => relay.alertDestinations(await token()),
    async disconnectSlack() {
      await relay.disconnectSlack(await token());
    },
    requestCredential: async (environmentId, clientProofKeyThumbprint, owner) => relay.connect(await token(), environmentId, clientProofKeyThumbprint, owner),
    createProofKey: keys.createProofKey,
    prove: keys.prove,
  };
}
