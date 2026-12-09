import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { generateSigningKeyPair, signJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience } from "@runnerbox/contracts";
import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// A database an older relay wrote, before links had owners, carried through the owners migration.

const ISSUER = "https://relay.example.com";
const USER = "user_alice";
const ENVIRONMENT = "11111111-2222-3333-4444-555555555555";
const TUNNEL_TARGET = "http://127.0.0.1:9";
// How every relay so far has named a person's tunnel.
const hostnameFor = (ownerId: string, environmentId: string) => `rbx-${createHash("sha256").update(`${ownerId}\0${environmentId}`).digest("hex").slice(0, 16)}.example.net`;

test("rows from before owners become the person's own links, keep their tunnel hostnames, and nobody relinks", async () => {
  const environment = await generateSigningKeyPair();
  const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const linkRow = (environmentId: string, key: string) =>
    `INSERT INTO links (user_id, environment_id, label, environment_public_key, http_base_url, linked_at) VALUES ('${USER}', '${environmentId}', 'example', ${quote(key)}, '${TUNNEL_TARGET}', '2026-01-01T00:00:00.000Z');`;
  const seeded = [
    linkRow(ENVIRONMENT, environment.publicKey),
    ...Array.from({ length: MAX_LINKS_PER_OWNER - 1 }, (_, index) => linkRow(`other-${index + 1}`, "key")),
    `INSERT INTO allocations (user_id, environment_id, hostname, http_base_url, tunnel_id, dns_record_id, origin_host, origin_port, state, generation, updated_at, recovery_registered_at)
     VALUES ('${USER}', '${ENVIRONMENT}', '${hostnameFor(USER, ENVIRONMENT)}', '${TUNNEL_TARGET}', 'tunnel-old', 'dns-old', '127.0.0.1', 4518, 'ready', 3, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');`,
    `INSERT INTO slack_destinations (user_id, team_id, team_name, channel, webhook_encrypted, token_encrypted, connected_at) VALUES ('${USER}', 'T1', 'team', '#alerts', 'sealed', 'sealed', '2026-01-01T00:00:00.000Z');`,
    `INSERT INTO alert_counts (user_id, hour, sent) VALUES ('${USER}', 999999999, 3);`,
    `INSERT INTO github_subscriptions (environment_id, user_id, kind, target, subscribed_at, expires_at) VALUES ('${ENVIRONMENT}', '${USER}', 'pull_requests', 42, 0, 99999999999999);`,
  ].join("\n");
  const store = createStore(sqliteD1({ before: "0005_owners.sql", sql: seeded }), Date.now);
  const tunnels = fakeTunnels(() => TUNNEL_TARGET);
  const keys = await generateSigningKeyPair();
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.net", requireHttps: false, cleanupMode: "off" },
    store,
    identity: fakeIdentity({ "token-alice": USER }),
    tunnels: tunnels.provider,
    now: Date.now,
    fetch,
  });
  const call = async (method: string, path: string, body?: object) => {
    const response = await relay.fetch(new Request(`${ISSUER}${path}`, { method, headers: { authorization: "Bearer token-alice", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> & { challenge?: string; error?: string } };
  };
  const linkProof = async (key: { publicKey: string; privateKey: string }, environmentId: string) => {
    const challenge = (await call("POST", "/v1/link/challenge")).body.challenge!;
    const iat = Math.floor(Date.now() / 1000);
    return signJwt({
      privateKey: key.privateKey,
      typ: CONNECT_TYP.linkProof,
      payload: {
        iss: environmentAudience(environmentId), aud: ISSUER, sub: environmentId, jti: crypto.randomUUID(), iat, exp: iat + 120,
        challenge, environmentId, environmentPublicKey: key.publicKey,
        descriptor: { environmentId, label: "example", serverVersion: "0.0.0", protocolVersion: 1 },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 4518 },
      },
    });
  };

  const migrated = await store.link({ ownerId: USER, environmentId: ENVIRONMENT });
  assert.deepEqual([migrated?.owner_kind, migrated?.linked_by, migrated?.environment_public_key], ["user", USER, environment.publicKey]);
  assert.equal(((await call("GET", "/v1/environments")).body as unknown as unknown[]).length, MAX_LINKS_PER_OWNER);
  assert.equal((await store.slackDestination(USER))?.channel, "#alerts");
  assert.deepEqual((await store.subscribers("pull_requests", 42, 10)).map((row) => row.owner_id), [USER]);

  // Linking again with the same key reuses the tunnel under the hostname it always had.
  assert.equal((await call("POST", "/v1/link", { proof: await linkProof(environment, ENVIRONMENT) })).status, 200);
  assert.deepEqual(tunnels.calls, [`provision tunnel-old ${hostnameFor(USER, ENVIRONMENT)} -> 127.0.0.1:4518`]);
  assert.equal((await store.allocation({ ownerId: USER, environmentId: ENVIRONMENT }))?.hostname, hostnameFor(USER, ENVIRONMENT));

  // The carried-over links are still the person's whole allowance.
  const oneMore = await call("POST", "/v1/link", { proof: await linkProof(await generateSigningKeyPair(), "55555555-2222-3333-4444-555555555555") });
  assert.deepEqual([oneMore.status, oneMore.body.error], [403, "link_limit_reached"]);
});

test("the link cap is per owner, and concurrent claims can't pass it", async () => {
  const store = createStore(sqliteD1(), Date.now);
  const claim = (ownerId: string, ownerKind: "user" | "org", index: number) =>
    store.claimLink(
      { owner_id: ownerId, owner_kind: ownerKind, linked_by: USER, environment_id: `env-${index}`, label: "example", environment_public_key: `key-${index}`, http_base_url: "https://example.net" },
      MAX_LINKS_PER_OWNER,
    );
  const outcomes = await Promise.all(
    [...Array.from({ length: 6 }, (_, index) => claim(USER, "user", index)), ...Array.from({ length: 6 }, (_, index) => claim("org_example", "org", index))],
  );
  assert.equal(outcomes.slice(0, 6).filter((outcome) => outcome === "claimed").length, MAX_LINKS_PER_OWNER);
  assert.equal(outcomes.slice(6).filter((outcome) => outcome === "claimed").length, MAX_LINKS_PER_OWNER);
  assert.equal((await store.linksForOwners(["org_example"])).length, MAX_LINKS_PER_OWNER);
  assert.deepEqual([...new Set((await store.linksForOwners(["org_example"])).map((link) => link.owner_kind))], ["org"]);
});
