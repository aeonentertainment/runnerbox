import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { createRelay } from "../relay.ts";
import { createStore } from "../store.ts";
import { fakeClerk } from "./fakeClerk.ts";
import { fakeIdentity, fakeTunnels } from "./fakes.ts";
import { serveFetch } from "./serveFetch.ts";
import { sqliteD1 } from "./sqliteD1.ts";
import { svixHeaders, WEBHOOK_SECRET } from "./svix.ts";

// The relay's real request handler and store over loopback HTTP, on the test D1, with Clerk's
// Backend API and Cloudflare stood in, for real servers to link to and real clients to reach them
// through. Every tunnel delivers to `tunnelTarget()` as it is when the link is made. `oauth` and
// `browser` map sign-in tokens to users: the desktop app and CLI, and the hosted web app.
export async function startRelayOverHttp(input: { tunnelTarget: () => string; oauth: Record<string, string>; browser?: Record<string, string> }) {
  const clerk = fakeClerk();
  const keys = await generateSigningKeyPair();
  const relay = createRelay({
    config: { issuer: "https://relay.example.com", signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "connect.example.com", requireHttps: false, cleanupMode: "off" },
    memberships: clerk.memberships,
    clerkWebhook: { secret: WEBHOOK_SECRET, clerk: clerk.objects },
    store: createStore(sqliteD1(), Date.now),
    identity: fakeIdentity(input.oauth, input.browser),
    tunnels: fakeTunnels(input.tunnelTarget).provider,
    now: Date.now,
    fetch: (resource, init) => fetch(resource, init),
  });
  const http = await serveFetch((request) => relay.fetch(request));
  // Delivers `event` as Clerk's webhook does, signed, and returns what the relay answered.
  const webhook = async (event: object) => {
    const body = JSON.stringify(event);
    const response = await fetch(`${http.url}/v1/clerk/webhook`, { method: "POST", headers: { "content-type": "application/json", ...(await svixHeaders(body)) }, body });
    return response.json();
  };
  return { url: http.url, clerk, webhook, close: http.close };
}
