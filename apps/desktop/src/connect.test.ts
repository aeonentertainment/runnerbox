import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { type ClientRuntime, ConnectionError, createClientRuntime, fetchProvenDescriptor } from "@runnerbox/client-runtime";
import type { ConnectRole } from "@runnerbox/contracts";
import { writeTestLink } from "@runnerbox/server/src/testing/connectGrant.ts";
import { fakeConnectRelay } from "@runnerbox/server/src/testing/fakeConnectRelay.ts";
import { connectionSettled, reviewSettingsSeen, reviewUnapprovedRepo } from "@runnerbox/server/src/testing/reviewSettingsSeen.ts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { createConnect } from "./connect.ts";
import { isHttpsPage } from "./httpsPage.ts";
import { KeychainUnavailable } from "./sealSecret.ts";

test("a sign-in that can't be saved without a keychain isn't held either", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-connect-"));
  // Stands in for the relay's config and Clerk's token endpoint.
  const stub = createServer((request, response) => {
    const base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    if (request.url === "/v1/config") return void response.end(JSON.stringify({ relayIssuer: base, clerkFrontendApi: base, cliClientId: "cli", desktopClientId: "desktop" }));
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ access_token: "clerk_access", refresh_token: "clerk_refresh", expires_in: 3600 }));
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  try {
    const relayUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    // The "browser" follows the authorize URL straight back to the app's redirect.
    const openBrowser = (url: string) => {
      const authorize = new URL(url);
      void fetch(`${authorize.searchParams.get("redirect_uri")}?code=abc&state=${authorize.searchParams.get("state")}`);
    };
    const connect = createConnect(directory, { available: () => false, encrypt: (text) => text, decrypt: (text) => text }, openBrowser);
    await assert.rejects(connect.signIn(relayUrl), KeychainUnavailable);
    assert.deepEqual(await connect.status(), { relayUrl: null, signedIn: false });
    assert.equal(await readFile(join(directory, "connect.json"), "utf8").catch(() => "missing"), "missing");
  } finally {
    stub.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("main hands only an https page with no username or password to the system browser", () => {
  assert.equal(isHttpsPage("https://app.example.com/settings/connections"), true);
  for (const url of ["http://app.example.com/plans", "https://user:pass@app.example.com/plans", "https://user@app.example.com/plans", "javascript:alert(1)", "file:///etc/passwd", "runnerbox://app/", "not a url"]) {
    assert.equal(isHttpsPage(url), false, url);
  }
});

test("plans open at the page the signed-in relay's config names at the press, and nowhere when it names none or a bad one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-connect-"));
  let plansUrl: string | undefined;
  const relay = createServer((request, response) => {
    const base = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
    if (request.url !== "/v1/config") return void response.writeHead(404).end();
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ relayIssuer: base, clerkFrontendApi: base, cliClientId: "cli", desktopClientId: "desktop", ...(plansUrl === undefined ? {} : { plansUrl }) }));
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  try {
    const relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
    const tokens = JSON.stringify({ accessToken: "clerk_access", refreshToken: null, expiresAt: Date.now() + 3_600_000 });
    await writeFile(join(directory, "connect.json"), JSON.stringify({ relayUrl, tokens, encrypted: false }));
    const opened: string[] = [];
    const connect = createConnect(directory, { available: () => false, encrypt: (text) => text, decrypt: (text) => text }, (url) => opened.push(url));

    plansUrl = "https://app.example.com/settings/connections";
    await connect.openPlans();
    // Each press reads the config again, so the page is the relay's as it is then.
    plansUrl = "https://app.example.com/plans";
    await connect.openPlans();
    assert.deepEqual(opened, ["https://app.example.com/settings/connections", "https://app.example.com/plans"]);

    plansUrl = undefined;
    await assert.rejects(connect.openPlans(), /doesn't name a page for plans/);
    for (const bad of ["http://app.example.com/plans", "https://user:pass@app.example.com/plans"]) {
      plansUrl = bad;
      await assert.rejects(connect.openPlans());
    }
    assert.equal(opened.length, 2);
  } finally {
    relay.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a relay that doesn't answer is named in words a person can act on, and one that refuses keeps its own", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-connect-"));
  const refusing = createServer((_request, response) => {
    response.statusCode = 503;
    response.end(JSON.stringify({ error: "relay_closed" }));
  });
  await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve));
  const refusingUrl = `http://127.0.0.1:${(refusing.address() as AddressInfo).port}`;
  // A port that was just free: nothing answers there.
  const gone = createServer();
  await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
  const goneHost = `127.0.0.1:${(gone.address() as AddressInfo).port}`;
  await new Promise((resolve) => gone.close(resolve));
  try {
    const connect = createConnect(directory, { available: () => false, encrypt: (text) => text, decrypt: (text) => text }, () => assert.fail("no browser"));
    await assert.rejects(connect.signIn(`http://${goneHost}`), { message: `Couldn't reach ${goneHost}. Check your connection, or use another relay.` });
    await assert.rejects(connect.signIn(refusingUrl), /The relay refused the request: relay_closed \(503\)/);
  } finally {
    refusing.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a relay whose config doesn't arrive in time reads as unreachable, not as the browser's abort", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-connect-"));
  // What fetch rejects with once the config's time limit passes.
  const fetched = mock.method(globalThis, "fetch", async () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  });
  try {
    const connect = createConnect(directory, { available: () => false, encrypt: (text) => text, decrypt: (text) => text }, () => assert.fail("no browser"));
    await assert.rejects(connect.signIn("https://relay.example.com"), { message: "Couldn't reach relay.example.com. Check your connection, or use another relay." });
  } finally {
    fetched.mock.restore();
    await rm(directory, { recursive: true, force: true });
  }
});

// The renderer's Connect, as the preload hands it over: main's calls, with a failure reduced to
// its message, which is all Electron's IPC carries.
const overIpc =
  <A extends ReadonlyArray<unknown>, R>(call: (...args: A) => Promise<R>) =>
  (...args: A) =>
    call(...args).catch((error: unknown) => Promise.reject(new Error(error instanceof Error ? error.message : String(error))));

test("through an organization's link, the desktop's Connect route holds each role's scopes and meets the server's refusals, and a removed member's or removed link's stops", async () => {
  const relayUrl = "https://relay.example.com";
  const org = { kind: "org", id: "org_example" } as const;
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-connect-"));
  const server = await startTestServer({ fixtures: false });
  try {
    // Signed in, as main keeps it.
    await writeFile(join(directory, "connect.json"), JSON.stringify({ relayUrl, tokens: JSON.stringify({ accessToken: "clerk-jwt", refreshToken: null, expiresAt: Date.now() + 3_600_000 }), encrypted: false }));
    const main = createConnect(directory, { available: () => false, encrypt: (text) => text, decrypt: (text) => text }, () => {});
    const { environmentId, publicKey } = await Effect.runPromise(fetchProvenDescriptor(server.baseUrl));
    await writeTestLink(server.stateDir, org);
    await reviewUnapprovedRepo(server.stateDir);
    const reach = async <A>(roles: Readonly<Record<string, ConnectRole>>, see: (runtime: ClientRuntime) => Promise<A>, gone: ReadonlyArray<string> = []) => {
      const relay = fakeConnectRelay({ relayUrl, server, environmentId, roles });
      for (const ownerId of gone) relay.gone.add(ownerId);
      const runtime = createClientRuntime({
        catalog: { list: async () => [], save: async () => {}, remove: async () => {} },
        connect: {
          status: main.status,
          signOut: main.signOut,
          environments: overIpc(main.environments),
          owners: overIpc(main.owners),
          requestCredential: overIpc(main.requestCredential),
          createProofKey: overIpc(main.createProofKey),
          prove: overIpc(async (keyId: string, request: { method: string; url: string }) => main.prove(keyId, request)),
        },
      });
      try {
        await runtime.addConnectRoute({ environmentId, label: "example", environmentPublicKey: publicKey, owner: org }, relayUrl);
        await connectionSettled(runtime, environmentId);
        assert.deepEqual(relay.asked, [org.id]);
        return await see(runtime);
      } finally {
        await runtime.remove(environmentId);
        relay.restore();
      }
    };

    const member = await reach({ [org.id]: "member" }, (runtime) => reviewSettingsSeen(runtime, environmentId));
    assert.deepEqual([member.scopes, member.canConfigure], [["history:read", "runners:read"], false]);
    const admin = await reach({ [org.id]: "admin" }, (runtime) => reviewSettingsSeen(runtime, environmentId));
    assert.deepEqual([admin.scopes, admin.canConfigure], [["history:read", "runners:read", "reviews:configure"], true]);
    // The two refusals an admin can meet, in the server's own words, which name the repository.
    assert.match(admin.setRepo, /hasn't approved that repository's account for Connect/);
    assert.match(admin.setRules, /^Rules apply to every repository with reviews on, .*someone\/else/);
    const removed = await reach({}, async (runtime) => runtime.store.getState().connections[environmentId]);
    assert.deepEqual(removed?.status === "disconnected" ? [removed.reason, removed.retryAt] : removed?.status, ["membership_ended", null]);
    assert.equal(removed?.status === "disconnected" ? removed.message : null, new ConnectionError({ reason: "membership_ended" }).message);
    // An admin removed the machine at the relay: only the refusal's message crosses IPC, and it still ends the route.
    const unlinked = await reach({ [org.id]: "admin" }, async (runtime) => runtime.store.getState().connections[environmentId], [org.id]);
    assert.deepEqual(unlinked?.status === "disconnected" ? [unlinked.reason, unlinked.retryAt, unlinked.message] : unlinked?.status, ["link_gone", null, new ConnectionError({ reason: "link_gone" }).message]);
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
