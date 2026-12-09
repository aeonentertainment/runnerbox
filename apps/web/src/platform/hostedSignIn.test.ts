import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { ClientPlatform } from "@runnerbox/client-runtime";
import type { RelayConfig } from "@runnerbox/contracts";
import { createClientRuntime } from "@runnerbox/client-runtime";
import { choosePlatform } from "./choosePlatform.ts";
import { type BridgedClerk, SIGN_OUT_LIMIT_MS } from "./clerkBridge.ts";
import { endHostedSession } from "./endHostedSession.ts";
import { setHostedSession } from "./hostedSession.ts";
import { hostedSignIn, type LoadedClerk, startHostedSignIn } from "./hostedSignIn.ts";

const relayUrl = "https://relay.example.com";
const RELAY: RelayConfig = {
  relayIssuer: relayUrl,
  clerkFrontendApi: "clerk.example.com",
  cliClientId: "cli",
  desktopClientId: "desktop",
  // A publishable key names its Frontend API host, base64 with a `$` after it.
  clerkPublishableKey: `pk_test_${btoa("clerk.example.com$")}`,
  webJwtTemplate: "runnerbox-relay",
};
const serve = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const hosted = (config: unknown) => choosePlatform(undefined, serve(config), false);

// Clerk as the page sees it: a session that's active until `end`, whose template tokens are numbered
// so a fresh one can be told from the last. A sign-out drops the session and tells listeners before
// it asks the server, as Clerk's does. `control.signOut` is the server's answer: it ends the session,
// refuses (the sign-out throws), can't be reached while offline (the sign-out resolves, as Clerk's
// does, with the client still holding the session), or never comes. `restore` stands for Clerk
// reading the still-live session back from its server. `switchTo` stands for Clerk's organization
// switcher, with whether the person may manage the new organization's billing.
function fakeClerk() {
  const control: { signOut: "ends" | "refuses" | "offline" | "hangs" } = { signOut: "ends" };
  let restore = () => {};
  const listeners = new Set<() => void>();
  const templates: string[] = [];
  let issued = 0;
  const signOuts: string[] = [];
  let organization: BridgedClerk["organization"] = { id: "org_example", name: "Example Org" };
  let managesBilling = false;
  let session: BridgedClerk["session"] = {
    checkAuthorization: ({ permission }) => permission === "org:sys_billing:manage" && managesBilling,
    status: "active",
    getToken: async ({ template }) => {
      templates.push(template);
      issued += 1;
      return `clerk-jwt-${issued}`;
    },
  };
  let signedInSessions: unknown[] = [session];
  const clerk: BridgedClerk = {
    get session() {
      return session;
    },
    get organization() {
      return organization;
    },
    get client() {
      return { signedInSessions };
    },
    addListener: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signOut: async ({ redirectUrl }) => {
      const kept = session;
      session = null;
      listeners.forEach((listener) => listener());
      if (control.signOut === "hangs") return new Promise<void>(() => {});
      if (control.signOut !== "ends") {
        restore = () => {
          session = kept;
          listeners.forEach((listener) => listener());
        };
        if (control.signOut === "refuses") throw new Error("Clerk refused the sign-out");
        return;
      }
      signedInSessions = [];
      signOuts.push(`signed out to ${redirectUrl}`);
    },
  };
  const end = () => {
    session = null;
    signedInSessions = [];
    listeners.forEach((listener) => listener());
  };
  const switchTo = (next: BridgedClerk["organization"], billing: boolean) => {
    organization = next;
    managesBilling = billing;
    listeners.forEach((listener) => listener());
  };
  return { clerk, templates, signOuts, end, control, switchTo, restore: () => restore() };
}

const PAGE = "https://app.example.com/settings/connections";
const loaded = (clerk: BridgedClerk): LoadedClerk => ({
  clerk,
  mountSignIn: () => () => {},
  mountOrganizationSwitcher: () => () => {},
  openAccount: () => {},
  openOrganizationBilling: () => {},
  page: () => PAGE,
});

const signOutProgress = () => {
  const state = hostedSignIn.getState();
  return state.phase === "ready" ? state.signOut : undefined;
};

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
  hostedSignIn.setState({ phase: "off" }, true);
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
    loadClerk: async (key) => (loadedWith.push(key), loaded(clerk)),
    onSignedIn: () => (signedIn += 1),
  });
  assert.deepEqual(loadedWith, [RELAY.clerkPublishableKey]);
  assert.equal(signedIn, 1);
  const state = hostedSignIn.getState();
  assert.deepEqual(state.phase === "ready" ? state.organization : undefined, { id: "org_example", name: "Example Org", managesBilling: false });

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

test("switching organizations in Clerk shows the new one, with whether the person may manage its billing, and keeps the session", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, switchTo } = fakeClerk();
  let signedIn = 0;
  const shown: unknown[] = [];
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => (signedIn += 1) });
  const unsubscribe = hostedSignIn.subscribe((state) => shown.push(state.phase === "ready" ? state.organization : undefined));
  try {
    switchTo({ id: "org_other", name: "Other Org" }, true);
    // Clerk tells listeners of changes that aren't a switch too; those show nothing new.
    switchTo({ id: "org_other", name: "Other Org" }, true);
    switchTo(null, false);
  } finally {
    unsubscribe();
  }
  assert.deepEqual(shown, [{ id: "org_other", name: "Other Org", managesBilling: true }, null]);
  assert.equal(signedIn, 1);
  assert.equal((await choice.platform.connect!.status()).signedIn, true);
});

test("a session Clerk loses ends the hosted session once, and the relay is asked nothing after", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, signOuts, end } = fakeClerk();
  let lost = 0;
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => {}, onLost: () => (lost += 1) });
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

test("signing out in the page signs out of Clerk, leaves the tab on its page, and isn't then taken for a lost session", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, signOuts } = fakeClerk();
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => {} });
  await choice.platform.connect?.signOut();
  assert.deepEqual(signOuts, [`signed out to ${PAGE}`]);
  assert.equal(signOutProgress(), "idle");
  assert.equal((await choice.platform.connect?.status())?.signedIn, false);
});

test("a sign-out Clerk refuses is kept beyond the page's clearing, uses Clerk's session no more, and clears once a retry reaches Clerk", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, signOuts, control, restore } = fakeClerk();
  let signedIn = 0;
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => (signedIn += 1) });

  control.signOut = "refuses";
  // Clearing the page's stores remounts every component, so whatever reports the failure must live
  // outside them: here nothing has failed yet when they're cleared.
  let progressWhenCleared: string | undefined;
  const runtime = createClientRuntime(choice.platform);
  await assert.rejects(endHostedSession({ runtime, platform: choice.platform, clearStores: () => (progressWhenCleared = signOutProgress()) }), /Clerk refused the sign-out/);
  assert.equal(progressWhenCleared, "idle");
  assert.equal(signOutProgress(), "failed");
  // Clerk's live session, read back, neither signs the page in again nor reaches the relay.
  restore();
  assert.equal(clerk.session?.status, "active");
  assert.equal(signOutProgress(), "failed");
  assert.equal(signedIn, 1);
  assert.equal((await choice.platform.connect?.status())?.signedIn, false);

  const state = hostedSignIn.getState();
  assert.equal(state.phase, "ready");
  await assert.rejects(state.phase === "ready" ? state.retrySignOut() : Promise.resolve());
  assert.equal(signOutProgress(), "failed");
  control.signOut = "ends";
  if (state.phase === "ready") await state.retrySignOut();
  assert.equal(signOutProgress(), "idle");
  assert.deepEqual(signOuts, [`signed out to ${PAGE}`]);
  assert.equal(signedIn, 1);
});

test("a sign-out Clerk resolves while offline, with its session still held, is reported as failed", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, control } = fakeClerk();
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => {} });
  control.signOut = "offline";
  await assert.rejects(choice.platform.connect?.signOut() ?? Promise.resolve(), /Clerk didn't confirm the sign-out/);
  assert.equal(signOutProgress(), "failed");
  assert.equal((await choice.platform.connect?.status())?.signedIn, false);
});

test("a sign-out Clerk never answers shows as under way, fails at the limit, and a new attempt then works", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const choice = await hosted({ relayUrl });
  const { clerk, control, signOuts } = fakeClerk();
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => {} });
  control.signOut = "hangs";
  const signingOut = choice.platform.connect?.signOut() ?? Promise.resolve();
  assert.equal(signOutProgress(), "pending");
  t.mock.timers.tick(SIGN_OUT_LIMIT_MS - 1);
  assert.equal(signOutProgress(), "pending");
  t.mock.timers.tick(1);
  await assert.rejects(signingOut, { name: "TimeoutError" });
  assert.equal(signOutProgress(), "failed");

  control.signOut = "ends";
  const state = hostedSignIn.getState();
  if (state.phase === "ready") await state.retrySignOut();
  assert.equal(signOutProgress(), "idle");
  assert.deepEqual(signOuts, [`signed out to ${PAGE}`]);
});

test("a relay whose sign-in settings don't agree with themselves or with config.json leaves Clerk unloaded", async () => {
  const choice = await hosted({ relayUrl });
  const mismatched: RelayConfig[] = [
    { ...RELAY, relayIssuer: "https://other-relay.example.com" },
    { ...RELAY, clerkPublishableKey: `pk_live_${btoa("clerk.other.example.com$")}` },
    { ...RELAY, clerkPublishableKey: "pk_test_not-a-key" },
  ];
  for (const config of mismatched) {
    await startHostedSignIn(choice, { ...never, readConfig: async () => config });
    assert.deepEqual(hostedSignIn.getState(), { phase: "unavailable", reason: "mismatched" });
  }
  // The same addresses written another way still agree.
  const { clerk } = fakeClerk();
  await startHostedSignIn(choice, {
    ...never,
    readConfig: async () => ({ ...RELAY, relayIssuer: `${relayUrl}/`, clerkFrontendApi: "https://clerk.example.com" }),
    loadClerk: async () => loaded(clerk),
    onSignedIn: () => {},
  });
  assert.equal(hostedSignIn.getState().phase, "ready");
});

test("a relay that doesn't answer in time says so, and trying again signs in", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk } = fakeClerk();
  let answers = false;
  await startHostedSignIn(choice, {
    ...never,
    readConfig: async () => {
      if (answers) return RELAY;
      throw new DOMException("The operation timed out.", "TimeoutError");
    },
    loadClerk: async () => loaded(clerk),
    onSignedIn: () => {},
  });
  const state = hostedSignIn.getState();
  assert.ok(state.phase === "unavailable" && state.reason === "timed-out" && state.retry);
  answers = true;
  state.retry();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(hostedSignIn.getState().phase, "ready");
});
