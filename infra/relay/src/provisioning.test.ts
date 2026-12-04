import assert from "node:assert/strict";
import { test } from "node:test";
import { signJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience } from "@runnerbox/contracts";
import { hostnameFor, ISSUER, setUp } from "./testing/organizationRelay.ts";

// An unlink landing while the relay provisions a tunnel: whatever provisioning made after the
// allocation was taken belongs to nobody, so it's deleted, or left for the sweep, and the caller
// gets 409 rather than a connector token.

const key = { ownerId: "user_dave", environmentId: "env-own" };
const ORIGIN = { localHttpHost: "127.0.0.1", localHttpPort: 4518 };

test("an unlink before the tunnel is made: the link answers 409, and the tunnel and DNS record made after are deleted", async () => {
  const { link, call, store, tunnels } = await setUp();
  tunnels.hooks.beforeProvision = async () => {
    tunnels.hooks.beforeProvision = undefined;
    assert.deepEqual((await call("token-dave", "POST", "/v1/environments/env-own/unlink")).body, { ok: true });
  };
  const linked = await link("token-dave", "env-own");
  assert.deepEqual([linked.status, linked.body], [409, { error: "provisioning_interrupted" }]);
  assert.deepEqual([tunnels.tunnels.size, tunnels.records.size], [0, 0]);
  assert.deepEqual([await store.link(key), await store.allocation(key)], [null, null]);
});

test("an unlink just after the tunnel is made: the link answers 409, and the DNS record made after the unlink's teardown is deleted too", async () => {
  const { link, call, store, tunnels } = await setUp();
  tunnels.hooks.afterTunnel = async () => {
    tunnels.hooks.afterTunnel = undefined;
    assert.deepEqual((await call("token-dave", "POST", "/v1/environments/env-own/unlink")).body, { ok: true });
  };
  const linked = await link("token-dave", "env-own");
  assert.deepEqual([linked.status, linked.body], [409, { error: "provisioning_interrupted" }]);
  assert.deepEqual([tunnels.tunnels.size, tunnels.records.size], [0, 0]);
  assert.ok(tunnels.calls.includes("release tunnel-1 and dns-tunnel-1"));
  assert.deepEqual([await store.link(key), await store.allocation(key)], [null, null]);
});

test("what provisioning made for a taken allocation, if Cloudflare won't delete it at once, is left for the sweep", async (t) => {
  let clock = Date.now();
  const { link, call, relay, tunnels } = await setUp({ now: () => clock });
  const logged = t.mock.method(console, "error", () => {});
  tunnels.hooks.afterTunnel = async () => {
    tunnels.hooks.afterTunnel = undefined;
    await call("token-dave", "POST", "/v1/environments/env-own/unlink");
    tunnels.hooks.failReleases = 1;
  };
  assert.equal((await link("token-dave", "env-own")).status, 409);
  assert.deepEqual([tunnels.tunnels.size, tunnels.records.size], [0, 1], "the DNS record is left");
  const [line] = logged.mock.calls.map((each) => JSON.parse(String(each.arguments[0])));
  assert.deepEqual(line.teardownDeferred, {
    ownerId: "user_dave",
    environmentId: "env-own",
    hostname: hostnameFor("user_dave", "env-own"),
    // Deleted by the unlink already; asked again, Cloudflare's 404 counts as done.
    tunnelId: "tunnel-1",
    dnsRecordId: "dns-tunnel-1",
    attempt: 1,
    tunnelName: hostnameFor("user_dave", "env-own").split(".")[0],
    error: "fake Cloudflare failure",
  });

  assert.equal((await relay.sweep()).teardowns.due, 0, "not before the backoff");
  clock += 5 * 60_000;
  assert.deepEqual((await relay.sweep()).teardowns, { due: 1, released: 1, deferred: 0, truncated: false });
  assert.equal(tunnels.records.size, 0);
});

test("an unlink while a replacement tunnel is made: the replace answers 409, and the new tunnel is deleted", async () => {
  const { link, call, store, tunnels } = await setUp();
  const linked = await link("token-dave", "env-own");
  // A sweep reclaimed the tunnel while the machine was away.
  const reclaimed = (await store.allocation(key))!;
  assert.ok(await store.claimTunnelRelease(key, reclaimed.generation, reclaimed.tunnel_id!));
  tunnels.tunnels.delete(reclaimed.tunnel_id!);

  tunnels.hooks.afterTunnel = async () => {
    tunnels.hooks.afterTunnel = undefined;
    assert.deepEqual((await call("token-dave", "POST", "/v1/environments/env-own/unlink")).body, { ok: true });
  };
  const iat = Math.floor(Date.now() / 1000);
  const proof = await signJwt({
    privateKey: linked.key.privateKey,
    typ: CONNECT_TYP.replace,
    payload: { iss: environmentAudience("env-own"), aud: ISSUER, sub: "env-own", jti: crypto.randomUUID(), iat, exp: iat + 60, environmentId: "env-own", cloudUserId: "user_dave", tunnelId: null, origin: ORIGIN },
  });
  assert.deepEqual(await call(null, "POST", "/v1/recovery/replace", { proof }), { status: 409, body: { error: "provisioning_interrupted" } });
  assert.deepEqual([tunnels.tunnels.size, tunnels.records.size], [0, 0]);
  assert.equal(await store.allocation(key), null);
});
