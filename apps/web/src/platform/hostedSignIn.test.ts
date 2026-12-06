import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { ClientPlatform } from "@runnerbox/client-runtime";
import type { RelayConfig } from "@runnerbox/contracts";
import { choosePlatform } from "./choosePlatform.ts";
import type { BridgedClerk } from "./clerkBridge.ts";
import { setHostedSession } from "./hostedSession.ts";
import { hostedSignIn, startHostedSignIn } from "./hostedSignIn.ts";

const relayUrl = "https://relay.example.com";
const RELAY: RelayConfig = {
  relayIssuer: relayUrl,
  clerkFrontendApi: "clerk.example.com",
  cliClientId: "cli",
  desktopClientId: "desktop",
  clerkPublishableKey: "pk_test_example",
  webJwtTemplate: "runnerbox-relay",
};
const serve = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const hosted = (config: unknown) => choosePlatform(undefined, serve(config), false);

// Clerk as the page sees it: a session that's active until `end`, whose template tokens are numbered
// so a fresh one can be told from the last.
function fakeClerk() {
  const listeners = new Set<() => void>();
  const templates: string[] = [];
  let issued = 0;
  const signOuts: string[] = [];
  let session: BridgedClerk["session"] = {
    status: "active",
    getToken: async ({ template }) => {
      templates.push(template);
      issued += 1;
      return `clerk-jwt-${issued}`;
    },
  };
  const clerk: BridgedClerk = {
    get session() {
      return session;
    },
    organization: { name: "Example Org" },
    addListener: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signOut: async () => {
      signOuts.push("signed out");
      session = null;
      listeners.forEach((listener) => listener());
    },
  };
  const end = () => {
    session = null;
    listeners.forEach((listener) => listener());
  };
  return { clerk, templates, signOuts, end };
}

const never = {
  readConfig: async () => assert.fail("the relay's config was read"),
  loadClerk: async () => assert.fail("Clerk was loaded"),
  onSignedIn: () => assert.fail("signed in"),
  onLost: () => assert.fail("lost"),
};

// Every relay call the platform makes, with the token it sent.
function relayCalls() {
  const sent: Array<string | null> = [];
  const fetched = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(new URL(String(input)).origin, relayUrl);
    sent.push(new Headers(init?.headers).get("authorization"));
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
  return { sent, restore: () => fetched.mock.restore() };
}

afterEach(() => {
  setHostedSession(null);
  hostedSignIn.setState({ phase: "off" });
});

test("a pairing-only deploy, the desktop app and the dev server never load Clerk or ask a relay", async () => {
  const bridge: ClientPlatform = { catalog: { list: async () => [], save: async () => {}, remove: async () => {} } };
  const choices = [
    await hosted({}),
    await choosePlatform(bridge, () => assert.fail("config.json was fetched"), false),
    await choosePlatform(undefined, async () => new Response("not found", { status: 404 }), true),
  ];
  for (const choice of choices) {
    await startHostedSignIn(choice, never);
    assert.equal(hostedSignIn.getState().phase, "off");
  }
});

test("a relay that takes no sign-ins from the page leaves Clerk unloaded, and says so", async () => {
  const { clerkPublishableKey: _key, webJwtTemplate: _template, ...plain } = RELAY;
  await startHostedSignIn(await hosted({ relayUrl }), { ...never, readConfig: async () => plain });
  assert.deepEqual(hostedSignIn.getState(), { phase: "unavailable", reason: "not-set-up" });
});

test("once Clerk has a session, the relay gets its template token on every call, a fresh one each time Clerk mints one", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, templates } = fakeClerk();
  const loadedWith: string[] = [];
  let signedIn = 0;
  await startHostedSignIn(choice, {
    ...never,
    readConfig: async (url) => (assert.equal(url, relayUrl), RELAY),
    loadClerk: async (key) => (loadedWith.push(key), { clerk, mountSignIn: () => () => {} }),
    onSignedIn: () => (signedIn += 1),
  });
  assert.deepEqual(loadedWith, ["pk_test_example"]);
  assert.equal(signedIn, 1);
  const state = hostedSignIn.getState();
  assert.equal(state.phase === "ready" ? state.organization : undefined, "Example Org");

  const connect = choice.platform.connect;
  assert.ok(connect);
  const relay = relayCalls();
  try {
    assert.equal((await connect.status()).signedIn, true);
    await connect.environments();
    await connect.environments();
  } finally {
    relay.restore();
  }
  assert.deepEqual(relay.sent, ["Bearer clerk-jwt-2", "Bearer clerk-jwt-3"]);
  assert.ok(templates.every((template) => template === "runnerbox-relay"));
});

test("a session Clerk loses ends the hosted session once, and the relay is asked nothing after", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, signOuts, end } = fakeClerk();
  let lost = 0;
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => ({ clerk, mountSignIn: () => () => {} }), onSignedIn: () => {}, onLost: () => (lost += 1) });
  end();
  end();
  assert.equal(lost, 1);
  assert.deepEqual(signOuts, []);

  const connect = choice.platform.connect;
  assert.ok(connect);
  const relay = relayCalls();
  try {
    assert.equal((await connect.status()).signedIn, false);
    await assert.rejects(connect.environments(), /Sign in to Runnerbox Connect first/);
  } finally {
    relay.restore();
  }
  assert.deepEqual(relay.sent, []);
});

test("signing out in the page signs out of Clerk and isn't then taken for a lost session", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, signOuts } = fakeClerk();
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => ({ clerk, mountSignIn: () => () => {} }), onSignedIn: () => {} });
  await choice.platform.connect?.signOut();
  assert.deepEqual(signOuts, ["signed out"]);
  assert.equal((await choice.platform.connect?.status())?.signedIn, false);
});
