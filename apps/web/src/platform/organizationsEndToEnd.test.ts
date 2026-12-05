import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ConnectionError, type ConnectionState, createClientRuntime } from "@runnerbox/client-runtime";
import { relayClient } from "@runnerbox/connect/relay";
import { startRelayOverHttp } from "@runnerbox/relay/src/testing/relayOverHttp.ts";
import { connectionSettled } from "@runnerbox/server/src/testing/reviewSettingsSeen.ts";
import { startTestServer } from "@runnerbox/server/src/testing/testServer.ts";
import * as Effect from "effect/Effect";
import { IDBFactory } from "fake-indexeddb";
import { createHostedPlatform } from "./hosted.ts";

// The path a person takes to an organization's machine, with nothing faked between the client and
// the machine: the hosted web app's platform and the client runtime, the relay's real request
// handler and store over HTTP, and real runnerbox servers. Only Clerk and Cloudflare are stood in.
// Alice is the organization's admin and also links a machine of her own; Bob is a member. Each
// signs in to the hosted app with a browser token, and to the CLI or desktop app with an OAuth one.

const org = { kind: "org", id: "org_example" } as const;
const APPROVED_REPO = "example/app";
const OTHER_REPO = "someone/else";

let machine: Awaited<ReturnType<typeof startTestServer>>;
let own: Awaited<ReturnType<typeof startTestServer>>;
let relay: Awaited<ReturnType<typeof startRelayOverHttp>>;
let tunnelTarget = "";

before(async () => {
  [machine, own] = await Promise.all([startTestServer({ fixtures: false }), startTestServer({ fixtures: false })]);
  relay = await startRelayOverHttp({
    tunnelTarget: () => tunnelTarget,
    oauth: { "oauth-alice": "user_alice" },
    browser: { "browser-alice": "user_alice", "browser-bob": "user_bob" },
  });
  relay.clerk.set("user_alice", org.id, "admin");
  relay.clerk.set("user_bob", org.id, "member");
  // As `runnerbox link --org org_example --github-account example`, then Alice's own machine.
  tunnelTarget = machine.tunnelBaseUrl;
  await Effect.runPromise(machine.cloudLink.link({ relayUrl: relay.url, accessToken: "oauth-alice", userId: "user_alice", owner: org, tunnelPort: machine.tunnelPort, policy: { membersOnly: false, githubAccounts: ["example"] } }));
  tunnelTarget = own.tunnelBaseUrl;
  await Effect.runPromise(own.cloudLink.link({ relayUrl: relay.url, accessToken: "oauth-alice", userId: "user_alice", tunnelPort: own.tunnelPort }));
});

// Each client's reconnect loop, stopped at the end even when a test fails.
const stops: Array<() => Promise<void>> = [];

after(async () => {
  await Promise.all(stops.map((stop) => stop()));
  await relay.close();
  await Promise.all([machine.close(), own.close()]);
});

async function until(done: () => boolean) {
  const deadline = Date.now() + 5_000;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done(), "timed out");
}

// The hosted app signed in as `token`'s holder, with a route to the organization's machine as the
// relay lists it to them.
async function signedIn(token: string) {
  const platform = createHostedPlatform({ relayUrl: relay.url, session: { getToken: async () => token, signOut: async () => {} }, indexedDb: new IDBFactory() });
  const runtime = createClientRuntime(platform);
  await runtime.load();
  const { environments } = await platform.connect!.environments();
  const listed = environments.find((each) => each.owner?.kind === "org");
  assert.ok(listed, "the organization's machine is listed");
  await runtime.addConnectRoute(listed, relay.url);
  stops.push(() => runtime.remove(listed.environmentId));
  const connection = () => runtime.store.getState().connections[listed.environmentId];
  const settled = await connectionSettled(runtime, listed.environmentId);
  // A review settings write, as the settings page words its outcome.
  const write = (repo: string) =>
    runtime.run(listed.environmentId, (client) => client["reviews.setPost"]({ repo, post: false })).then(
      () => "saved",
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    );
  return { platform, runtime, listed, settled, connection, write };
}

// What a connection that stopped for more than a dropped socket shows: why, and whether it tries
// again on its own.
const stopped = (connection: ConnectionState | undefined) =>
  connection?.status === "disconnected" && connection.reason !== "unreachable" ? { reason: connection.reason, message: connection.message, retrying: connection.retryAt !== null } : null;

test("members and admins reach an organization's machine through the relay, at their roles, until the relay removes them or it", async () => {
  // A member: listed with the organization and role, a read-only session, and no review settings.
  const bob = await signedIn("browser-bob");
  assert.deepEqual([bob.listed.owner, bob.listed.role], [org, "member"]);
  assert.equal(bob.settled?.status, "connected");
  assert.deepEqual(bob.settled?.scopes, ["history:read", "runners:read"]);
  assert.equal((await bob.runtime.run(bob.listed.environmentId, (client) => client["reviews.status"]())).canConfigure, false);

  // An admin: review settings for the account the owner approved, and the server's refusal for another.
  const alice = await signedIn("browser-alice");
  assert.deepEqual([alice.listed.owner, alice.listed.role], [org, "admin"]);
  assert.deepEqual(alice.settled?.scopes, ["history:read", "runners:read", "reviews:configure"]);
  assert.equal(await alice.write(APPROVED_REPO), "saved");
  assert.equal(await alice.write(OTHER_REPO), "The machine's owner hasn't approved that repository's account for Connect.");

  // Bob leaves the organization: Clerk's webhook ends his session on the machine, and asking again
  // ends in a state that says so. Alice's session stays.
  relay.clerk.remove("user_bob", org.id);
  const event = { type: "organizationMembership.deleted", data: { organization: { id: org.id }, public_user_data: { user_id: "user_bob" } } };
  assert.deepEqual(await relay.webhook(event), { outcome: "handled", machines: 1, reached: 1 });
  await until(() => bob.connection()?.status === "disconnected");
  bob.runtime.reconnect(bob.listed.environmentId);
  await until(() => stopped(bob.connection()) !== null);
  assert.deepEqual(stopped(bob.connection()), { reason: "membership_ended", message: new ConnectionError({ reason: "membership_ended" }).message, retrying: false });
  assert.equal(alice.connection()?.status, "connected");
  assert.equal(await alice.write(APPROVED_REPO), "saved");

  // Alice removes the machine at the relay, from the desktop app or CLI. The machine learns it on
  // its next signed call, keeps when, and serves no Connect session from then on. Alice's client
  // asks again, is told the link is gone, and stops asking.
  assert.deepEqual(await relayClient(relay.url).removeLink("oauth-alice", alice.listed.environmentId, org), { ok: true });
  assert.equal((await Effect.runPromise(Effect.flip(machine.cloudLink.registerRecovery)))._tag, "NotLinked");
  assert.equal(typeof (await Effect.runPromise(machine.cloudLink.policy)).unlinkedByRelayAt, "string");
  await until(() => alice.connection()?.status === "disconnected");
  alice.runtime.reconnect(alice.listed.environmentId);
  await until(() => stopped(alice.connection()) !== null);
  assert.deepEqual(stopped(alice.connection()), { reason: "link_gone", message: new ConnectionError({ reason: "link_gone" }).message, retrying: false });
  // The relay's next list leaves the machine out, and the hosted app forgets it as it reads that.
  const listed = await alice.platform.connect!.environments();
  assert.deepEqual(listed.environments.map((each) => each.owner), [{ kind: "user", id: "user_alice" }]);
  await alice.runtime.forgetUnlisted(listed, relay.url);
  assert.deepEqual(alice.runtime.store.getState().environments, []);
});

test("while Clerk can't be read, the list holds the person's own machines and says organizations are missing", async () => {
  const platform = createHostedPlatform({ relayUrl: relay.url, session: { getToken: async () => "browser-alice", signOut: async () => {} }, indexedDb: new IDBFactory() });
  relay.clerk.state.down = true;
  try {
    const listed = await platform.connect!.environments();
    assert.deepEqual([listed.environments.map((each) => each.owner), listed.organizationsUnavailable], [[{ kind: "user", id: "user_alice" }], true]);
  } finally {
    relay.clerk.state.down = false;
  }
  assert.equal((await platform.connect!.environments()).organizationsUnavailable, false);
});
