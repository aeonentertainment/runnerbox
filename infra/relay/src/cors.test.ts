import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";
import type { WebAppConfig } from "./webApp.ts";

// What a browser page can read from the relay: only the hosted web app's own origin, only on the
// routes it calls.

const ISSUER = "https://relay.example.com";
const APP = "https://app.example.com";
const WEB_APP: WebAppConfig = { publishableKey: "pk_test_example", jwtTemplate: "runnerbox-relay", origins: [APP] };

async function relayWith(webApp?: WebAppConfig) {
  const keys = await generateSigningKeyPair();
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.net", requireHttps: false, cleanupMode: "off" },
    webApp,
    store: createStore(sqliteD1(), Date.now),
    identity: fakeIdentity({}, { "token-browser": "user_alice" }),
    tunnels: fakeTunnels(() => "http://127.0.0.1:9").provider,
    now: Date.now,
    fetch,
  });
  return (method: string, path: string, headers: Record<string, string> = {}) => relay.fetch(new Request(`${ISSUER}${path}`, { method, headers }));
}

const corsHeaders = (response: Response) => Object.fromEntries([...response.headers].filter(([name]) => name.startsWith("access-control-") || name === "vary"));

test("the web app's exact origin can read the routes it calls, and nothing allows credentials", async () => {
  const call = await relayWith(WEB_APP);
  for (const [method, path] of [["GET", "/v1/config"], ["GET", "/v1/environments"], ["GET", "/v1/alerts/destinations"]] as const) {
    assert.deepEqual(corsHeaders(await call(method, path,{ origin: APP, authorization: "Bearer token-browser" })), { "access-control-allow-origin": APP, vary: "Origin" }, path);
  }
  // A refusal is readable too, so the page can tell a sign-in problem from a network one.
  const refused = await call("GET", "/v1/environments", { origin: APP });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("access-control-allow-origin"), APP);

  // Another origin, a lookalike and a trailing slash get nothing to read.
  for (const origin of ["https://evil.example.com", "https://app.example.com.evil.example.com", `${APP}/`, "null"]) {
    assert.deepEqual(corsHeaders(await call("GET", "/v1/config", { origin })), { vary: "Origin" }, origin);
  }
});

test("a preflight is answered for the web app's routes only", async () => {
  const call = await relayWith(WEB_APP);
  const preflight = await call("OPTIONS", "/v1/environments/env-1/connect", { origin: APP, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" });
  assert.equal(preflight.status, 204);
  assert.deepEqual(corsHeaders(preflight), {
    "access-control-allow-origin": APP,
    "access-control-allow-methods": "GET, POST, DELETE",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    vary: "Origin",
  });
  // Disconnecting Slack is the one DELETE the app sends.
  const disconnect = await call("OPTIONS", "/v1/alerts/slack", { origin: APP, "access-control-request-method": "DELETE", "access-control-request-headers": "authorization" });
  assert.equal(disconnect.status, 204);
  assert.equal(disconnect.headers.get("access-control-allow-origin"), APP);
  assert.equal(disconnect.headers.get("access-control-allow-methods"), "GET, POST, DELETE");
  const foreign = await call("OPTIONS", "/v1/alerts/slack", { origin: "https://evil.example.com", "access-control-request-method": "DELETE" });
  assert.deepEqual(corsHeaders(foreign), { vary: "Origin" });
  // A method the route doesn't take from a browser.
  assert.equal((await call("OPTIONS", "/v1/environments", { origin: APP, "access-control-request-method": "DELETE" })).status, 404);
});

test("machine routes, starting a Slack install, Slack's callbacks and the GitHub routes answer the web app's origin with no CORS at all", async () => {
  const call = await relayWith(WEB_APP);
  const machineRoutes = [
    ["POST", "/v1/link/challenge"],
    ["POST", "/v1/link"],
    ["POST", "/v1/unlink"],
    ["POST", "/v1/recovery/register"],
    ["POST", "/v1/recovery/replace"],
    ["POST", "/v1/alerts/notify"],
    // Started only from the desktop app or CLI; see browserRoutes.ts.
    ["POST", "/v1/alerts/slack/connect"],
    ["GET", "/v1/alerts/slack/callback"],
    ["POST", "/v1/alerts/slack/events"],
    ["POST", "/v1/github/events"],
    ["POST", "/v1/github/subscriptions"],
    ["POST", "/v1/github/pass"],
  ] as const;
  for (const [method, path] of machineRoutes) {
    assert.deepEqual(corsHeaders(await call(method, path, { origin: APP, authorization: "Bearer token-browser" })), {}, path);
    const preflight = await call("OPTIONS", path, { origin: APP, "access-control-request-method": method });
    assert.deepEqual([preflight.status, corsHeaders(preflight)], [404, {}], `${path} preflight`);
  }
});

test("a relay without the web app answers no browser page", async () => {
  const call = await relayWith();
  assert.deepEqual(corsHeaders(await call("GET", "/v1/config", { origin: APP })), {});
  assert.equal((await call("OPTIONS", "/v1/environments", { origin: APP, "access-control-request-method": "GET" })).status, 404);
});
