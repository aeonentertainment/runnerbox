import assert from "node:assert/strict";
import { test } from "node:test";
import { signJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience } from "@runnerbox/contracts";
import type { D1Like, D1Statement } from "./store.ts";
import { hostnameFor, ISSUER, setUp } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// An unlink, or another link of the same machine, landing while the relay provisions a tunnel:
// whatever provisioning made after the allocation was taken belongs to nobody, so it's deleted, or
// left for the sweep, and the caller gets 409 rather than a connector token. And what provisioning
// made before a failure is recorded, so the next attempt reuses it and a teardown deletes it.

const key = { ownerId: "user_dave", environmentId: "env-own" };
const ORIGIN = { localHttpHost: "127.0.0.1", localHttpPort: 4518 };

// Links `environmentId` with the same machine key each time, as `serve` retrying a link does.
async function relinker(relay: Awaited<ReturnType<typeof setUp>>, environmentId: string) {
  const machineKey = await relay.machines.add(environmentId);
  return async () => {
    const challenge = await relay.call("token-dave", "POST", "/v1/link/challenge");
    return relay.call("token-dave", "POST", "/v1/link", { proof: await relay.linkProof(machineKey, environmentId, challenge.body.challenge) });
  };
}

// D1 that holds each of the first `count` statements matching `pattern`, once run, until all of
// them have run: two requests' statements land between each other's, as on a busy Worker.
function interleaving(db: D1Like, pattern: RegExp, count: number): D1Like {
  let arrived = 0;
  let open = () => {};
  const allArrived = new Promise<void>((resolve) => (open = resolve));
  const gate = async (sql: string) => {
    if (!pattern.test(sql) || arrived >= count) return;
    if (++arrived === count) open();
    await allArrived;
  };
  const inner = new WeakMap<D1Statement, D1Statement>();
  const wrap = (statement: D1Statement, sql: string): D1Statement => {
    const wrapped: D1Statement = {
      bind: (...values) => wrap(statement.bind(...values), sql),
      first: async <T>() => {
        const row = await statement.first<T>();
        await gate(sql);
        return row;
      },
      run: async () => {
        const result = await statement.run();
        await gate(sql);
        return result;
      },
      all: <T>() => statement.all<T>(),
    };
    inner.set(wrapped, statement);
    return wrapped;
  };
  return { prepare: (sql) => wrap(db.prepare(sql), sql), batch: (statements) => db.batch(statements.map((each) => inner.get(each) ?? each)) };
}

test("two first links of one machine at once: one gets the tunnel, the other 409, and nothing is left untracked", async () => {
  const relay = await setUp({ db: interleaving(sqliteD1(), /^\s*INSERT INTO allocations/, 2) });
  const relink = await relinker(relay, "env-own");
  const answers = await Promise.all([relink(), relink()]);
  assert.deepEqual(answers.map((each) => each.status).toSorted(), [200, 409]);
  assert.ok(answers.some((each) => each.body.error === "provisioning_interrupted"));
  const allocation = await relay.store.allocation(key);
  assert.deepEqual([[...relay.tunnels.tunnels.keys()], [...relay.tunnels.records.keys()]], [[allocation?.tunnel_id], [allocation?.dns_record_id]]);
});

test("a DNS record made before the connector token request failed is recorded: the next link reuses it, and an unlink deletes it", async () => {
  const relay = await setUp();
  const relink = await relinker(relay, "env-own");
  relay.tunnels.hooks.failTokens = 1;
  assert.deepEqual((await relink()).body, { error: "tunnel_provisioning_failed" });
  assert.equal((await relay.store.allocation(key))?.dns_record_id, "dns-tunnel-1");
  const linked = await relink();
  assert.equal(linked.status, 200, "not refused as a second record for the hostname");
  assert.deepEqual([[...relay.tunnels.tunnels.keys()], [...relay.tunnels.records.keys()]], [["tunnel-1"], ["dns-tunnel-1"]]);

  const other = await setUp();
  const linkOther = await relinker(other, "env-own");
  other.tunnels.hooks.failTokens = 1;
  assert.equal((await linkOther()).status, 502);
  assert.deepEqual((await other.call("token-dave", "POST", "/v1/environments/env-own/unlink")).body, { ok: true });
  assert.deepEqual([other.tunnels.tunnels.size, other.tunnels.records.size], [0, 0]);
});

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
