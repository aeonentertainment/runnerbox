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
// switcher, and a change of role, with whether the person may manage that organization's billing.
// `setStatus` moves the session between active and a task left, such as choosing an organization.
function fakeClerk(initialStatus = "active") {
  const control: { signOut: "ends" | "refuses" | "offline" | "hangs" } = { signOut: "ends" };
  let restore = () => {};
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const templates: string[] = [];
  let issued = 0;
  const signOuts: string[] = [];
  let organization: BridgedClerk["organization"] = { id: "org_example", name: "Example Org" };
  // Each organization the person belongs to, and whether they may manage its billing.
  const managesBilling = new Map([["org_example", false]]);
  let status = initialStatus;
  let session: BridgedClerk["session"] = {
    get status() {
      return status;
    },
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
    get user() {
      return session && { organizationMemberships: [...managesBilling].map(([id, manages]) => ({ organization: { id }, permissions: manages ? ["org:sys_billing:manage", "org:sys_memberships:read"] : ["org:sys_memberships:read"] })) };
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
      notify();
      if (control.signOut === "hangs") return new Promise<void>(() => {});
      if (control.signOut !== "ends") {
        restore = () => {
          session = kept;
          notify();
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
    notify();
  };
  const switchTo = (next: BridgedClerk["organization"], billing: boolean) => {
    organization = next;
    if (next) managesBilling.set(next.id, billing);
    notify();
  };
  const setStatus = (next: string) => {
    status = next;
    notify();
  };
  return { clerk, templates, signOuts, end, control, switchTo, setStatus, restore: () => restore() };
}

const PAGE = "https://app.example.com/settings/connections";
const loaded = (clerk: BridgedClerk): LoadedClerk => ({
  clerk,
  openSignIn: () => {},
  mountOrganizationSwitcher: () => () => {},
  mountUserButton: () => () => {},
  openAccountBilling: () => {},
  openOrganizationBilling: async () => {},
  page: () => PAGE,
});

const organizations = () => {
  const state = hostedSignIn.getState();
  return state.phase === "ready" ? state.organizations : undefined;
};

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
  assert.deepEqual(organizations(), { active: { id: "org_example", name: "Example Org" }, billing: [] });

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

test("switching organizations in Clerk shows the new one, with the ones whose billing the person may manage, and keeps the session", async () => {
  const choice = await hosted({ relayUrl });
  const { clerk, switchTo } = fakeClerk();
  let signedIn = 0;
  const shown: unknown[] = [];
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => (signedIn += 1) });
  const unsubscribe = hostedSignIn.subscribe(() => shown.push(organizations()));
  try {
    switchTo({ id: "org_other", name: "Other Org" }, true);
    // Clerk tells listeners of changes that aren't a switch too; those show nothing new.
    switchTo({ id: "org_other", name: "Other Org" }, true);
    switchTo(null, false);
  } finally {
    unsubscribe();
  }
  assert.deepEqual(shown, [
    { active: { id: "org_other", name: "Other Org" }, billing: ["org_other"] },
    { active: null, billing: ["org_other"] },
  ]);
  assert.equal(signedIn, 1);
  assert.equal((await choice.platform.connect!.status()).signedIn, true);
});

test("a change of role in the active organization shows whether the person may now manage its billing", async () => {
  const { clerk, switchTo } = fakeClerk();
  await startHostedSignIn(await hosted({ relayUrl }), { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => {} });
  switchTo({ id: "org_example", name: "Example Org" }, true);
  assert.deepEqual(organizations(), { active: { id: "org_example", name: "Example Org" }, billing: ["org_example"] });
  switchTo({ id: "org_example", name: "Example Org" }, false);
  assert.deepEqual(organizations(), { active: { id: "org_example", name: "Example Org" }, billing: [] });
});

test("a session with a task left shows no organization until it's active, and a lost one clears them", async () => {
  const { clerk, setStatus, end } = fakeClerk("pending");
  await startHostedSignIn(await hosted({ relayUrl }), { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(clerk), onSignedIn: () => {}, onLost: () => {} });
  assert.deepEqual(organizations(), { active: null, billing: [] });
  setStatus("active");
  assert.deepEqual(organizations(), { active: { id: "org_example", name: "Example Org" }, billing: [] });
  end();
  assert.deepEqual(organizations(), { active: null, billing: [] });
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

test("a sign-out from Clerk's own account button ends the hosted session, and is checked as the page's own is", async () => {
  const choice = await hosted({ relayUrl });
  const online = fakeClerk();
  let lost = 0;
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(online.clerk), onSignedIn: () => {}, onLost: () => (lost += 1) });
  // The button calls Clerk's sign-out itself, never the page's.
  await online.clerk.signOut({ redirectUrl: "https://app.example.com/" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lost, 1);
  assert.equal(signOutProgress(), "idle");
  assert.equal((await choice.platform.connect?.status())?.signedIn, false);

  // Offline, Clerk drops its session and resolves, with the session still live in its cookies.
  const offline = fakeClerk();
  await startHostedSignIn(choice, { ...never, readConfig: async () => RELAY, loadClerk: async () => loaded(offline.clerk), onSignedIn: () => {}, onLost: () => {} });
  offline.control.signOut = "offline";
  await offline.clerk.signOut({ redirectUrl: "https://app.example.com/" });
  await new Promise((resolve) => setImmediate(resolve));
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
