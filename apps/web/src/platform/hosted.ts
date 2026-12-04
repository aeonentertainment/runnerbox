import type { ClientPlatform } from "@runnerbox/client-runtime";
import { relayClient } from "@runnerbox/connect/relay";
import type { HostedSession } from "./hostedSession.ts";
import { memoryCatalog } from "./memoryCatalog.ts";
import { proofKeys } from "./proofKeys.ts";

// The web app on a hosted origin: Connect only, through the one relay its deploy names, signed in
// with Clerk in the page. Its keys, environment list and sessions live in this page's memory, and
// it writes no credential, token or key anywhere. (The app's own preferences and drafts still sit
// in local storage.) With no `ssh`, `updates`, `signIn` or `connectSlack`, the pages that hide by
// capability hide SSH routes, app updates, the relay URL field and starting a Slack install, which
// the relay refuses from a browser sign-in.
export function createHostedPlatform(input: { relayUrl: string; session: HostedSession }): ClientPlatform {
  const { relayUrl, session } = input;
  const relay = relayClient(relayUrl);
  const keys = proofKeys();
  const token = async () => {
    const current = await session.getToken();
    if (current === null) throw new Error("Sign in to Runnerbox Connect first.");
    return current;
  };
  return {
    catalog: memoryCatalog(),
    connect: {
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
      alertDestinations: async () => relay.alertDestinations(await token()),
      async disconnectSlack() {
        await relay.disconnectSlack(await token());
      },
      requestCredential: async (environmentId, clientProofKeyThumbprint, owner) => relay.connect(await token(), environmentId, clientProofKeyThumbprint, owner),
      createProofKey: keys.createProofKey,
      prove: keys.prove,
    },
  };
}
