import type { ClientPlatform } from "@runnerbox/client-runtime";
import { relayClient } from "@runnerbox/connect/relay";
import type { HostedSession } from "./hostedSession.ts";
import { memoryCatalog } from "./memoryCatalog.ts";
import { proofKeys } from "./proofKeys.ts";

// The web app on a hosted origin: Connect only, through the one relay its deploy names, signed in
// with Clerk in the page. Its keys, environment list and sessions live in this page's memory, and
// it writes no credential, token or key anywhere. (The app's own preferences and drafts still sit
// in local storage.) With no `ssh`, `updates` or `signIn`, the pages that hide by
// capability hide SSH routes, app updates and the relay URL field.
export function createHostedPlatform(input: { relayUrl: string; session: HostedSession; openTab?: (url: string) => void }): ClientPlatform {
  const { relayUrl, session, openTab = (url) => void window.open(url, "_blank", "noopener,noreferrer") } = input;
  const relay = relayClient(relayUrl);
  const token = async () => {
    const current = await session.getToken();
    if (current === null) throw new Error("Sign in to Runnerbox Connect first.");
    return current;
  };
  return {
    catalog: memoryCatalog(),
    connect: {
      requiresRelayPin: true,
      status: async () => ({ relayUrl, signedIn: (await session.getToken()) !== null }),
      signOut: () => session.signOut(),
      environments: async () => relay.environments(await token()),
      alertDestinations: async () => relay.alertDestinations(await token()),
      // Opens Slack's own install screen in a new tab, and only that.
      async connectSlack() {
        const { url } = await relay.connectSlack(await token());
        if (!url.startsWith("https://slack.com/oauth/v2/authorize?")) throw new Error("The relay sent an address that isn't Slack's.");
        openTab(url);
      },
      async disconnectSlack() {
        await relay.disconnectSlack(await token());
      },
      requestCredential: async (environmentId, clientProofKeyThumbprint) => relay.connect(await token(), environmentId, clientProofKeyThumbprint),
      ...proofKeys(),
    },
  };
}
