import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";
import type { WebAppConfig } from "./webApp.ts";

// The hosted web app's sign-in at the relay: which routes take it, and what `/v1/config` says.
// Which tokens count as one is identity.test.ts's.

const ISSUER = "https://relay.example.com";
const WEB_APP: WebAppConfig = { publishableKey: "pk_test_example", jwtTemplate: "runnerbox-relay", origins: ["https://app.example.com"] };

async function relayWith(webApp?: WebAppConfig) {
  const keys = await generateSigningKeyPair();
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.net", requireHttps: false, cleanupMode: "off" },
    webApp,
    slack: { clientId: "slack-client", clientSecret: "slack-secret", signingSecret: "slack-signing", sealingKey: Buffer.alloc(32).toString("base64") },
    store: createStore(sqliteD1(), Date.now),
    identity: fakeIdentity({ "token-desktop": "user_alice" }, { "token-browser": "user_alice" }),
    tunnels: fakeTunnels(() => "http://127.0.0.1:9").provider,
    now: Date.now,
    fetch,
  });
  return async (method: string, path: string, token?: string) => {
    const response = await relay.fetch(
      new Request(`${ISSUER}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(method === "POST" ? { body: JSON.stringify({ clientProofKeyThumbprint: "thumbprint" }) } : {}),
      }),
    );
    return { status: response.status, body: (await response.json()) as unknown };
  };
}

test("a browser sign-in is refused on linking, link challenges and removing a link, and taken on the routes the web app calls", async () => {
  const call = await relayWith(WEB_APP);
  for (const path of ["/v1/link/challenge", "/v1/link", "/v1/environments/env-a/unlink"]) {
    assert.deepEqual(await call("POST", path, "token-browser"), { status: 403, body: { error: "browser_sign_in_not_allowed" } }, path);
  }
  // The desktop's sign-in still gets a challenge.
  assert.equal((await call("POST", "/v1/link/challenge", "token-desktop")).status, 200);

  assert.deepEqual(await call("GET", "/v1/environments", "token-browser"), { status: 200, body: [] });
  assert.deepEqual(await call("GET", "/v1/alerts/destinations", "token-browser"), { status: 200, body: { slack: null } });
  // Reading the destination and disconnecting work from the page; starting an install doesn't.
  assert.deepEqual(await call("DELETE", "/v1/alerts/slack", "token-browser"), { status: 200, body: { ok: true } });
  assert.deepEqual(await call("POST", "/v1/alerts/slack/connect", "token-browser"), { status: 403, body: { error: "browser_sign_in_not_allowed" } });
  const install = await call("POST", "/v1/alerts/slack/connect", "token-desktop");
  assert.equal(install.status, 200, "the desktop's sign-in still starts a Slack install");
  assert.match(String((install.body as { url?: string }).url), /^https:\/\/slack\.com\/oauth\/v2\/authorize\?/);
  // Past sign-in, to the user's own link, which doesn't exist.
  for (const [method, path] of [["POST", "/v1/environments/env-1/connect"], ["GET", "/v1/environments/env-1/status"]] as const) {
    assert.deepEqual(await call(method, path, "token-browser"), { status: 403, body: { error: "environment_link_not_found" } }, path);
  }
});

test("/v1/config names the web sign-in only on a relay that has one", async () => {
  const without = await relayWith();
  const plain = { relayIssuer: ISSUER, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop" };
  assert.deepEqual((await without("GET", "/v1/config")).body, plain);
  const withApp = await relayWith(WEB_APP);
  assert.deepEqual((await withApp("GET", "/v1/config")).body, { ...plain, clerkPublishableKey: "pk_test_example", webJwtTemplate: "runnerbox-relay" });
});
