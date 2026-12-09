import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { RelayConfig } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";
import worker, { type Env } from "./worker.ts";

// The hosted web app's three bindings, read the way the deployed Worker reads them: all three
// turn it on, and anything less leaves the relay as it was.

const ISSUER = "https://relay.example.com";
const APP = "https://app.example.com";

test("the web app's sign-in is on only with all three bindings, and a partial set fails closed", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
  const clerk = createServer((_request, response) => void response.end(jwks));
  await new Promise<void>((resolve) => clerk.listen(0, "127.0.0.1", resolve));
  const frontendApi = `http://127.0.0.1:${(clerk.address() as AddressInfo).port}`;
  const signing = await generateSigningKeyPair();
  const token = await new SignJWT({ azp: APP, aud: ISSUER }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(frontendApi).setSubject("user_alice").setIssuedAt().setExpirationTime("60s").sign(privateKey);
  const base: Env = {
    DB: sqliteD1(),
    RELAY_ISSUER: `${ISSUER}/`,
    RELAY_SIGNING_PRIVATE_KEY: signing.privateKey,
    RELAY_SIGNING_PUBLIC_KEY: signing.publicKey,
    CLERK_FRONTEND_API: frontendApi,
    CLERK_CLI_CLIENT_ID: "cli",
    CLERK_DESKTOP_CLIENT_ID: "desktop",
    CLOUDFLARE_ACCOUNT_ID: "account",
    CLOUDFLARE_ZONE_ID: "zone",
    CLOUDFLARE_API_TOKEN: "unused",
    TUNNEL_BASE_DOMAIN: "example.net",
  };
  const web = { CLERK_PUBLISHABLE_KEY: "pk_test_example", CLERK_WEB_JWT_TEMPLATE: "runnerbox-relay", WEB_APP_ORIGINS: APP };
  const ask = async (env: Env) => {
    const call = (path: string, headers: Record<string, string> = {}) => worker.fetch(new Request(`${ISSUER}${path}`, { headers }), env, { waitUntil: () => {} });
    const config = (await (await call("/v1/config")).json()) as Record<string, unknown>;
    return { webJwtTemplate: config.webJwtTemplate, environments: (await call("/v1/environments", { authorization: `Bearer ${token}` })).status };
  };
  try {
    assert.deepEqual(await ask({ ...base, ...web }), { webJwtTemplate: "runnerbox-relay", environments: 200 });
    const partial: ReadonlyArray<Partial<Env>> = [
      {},
      { CLERK_PUBLISHABLE_KEY: "" },
      { CLERK_WEB_JWT_TEMPLATE: "" },
      { WEB_APP_ORIGINS: "" },
      { WEB_APP_ORIGINS: "http://app.example.com" },
    ];
    for (const without of partial) {
      const env = Object.keys(without).length === 0 ? base : { ...base, ...web, ...without };
      assert.deepEqual(await ask(env), { webJwtTemplate: undefined, environments: 401 }, JSON.stringify(without));
    }
  } finally {
    clerk.close();
  }
});

test("a malformed PLAN_LINK_LIMITS, or plans without Clerk's secret key, stops the relay instead of being ignored", async () => {
  const signing = await generateSigningKeyPair();
  const base: Env = {
    DB: sqliteD1(),
    RELAY_ISSUER: ISSUER,
    RELAY_SIGNING_PRIVATE_KEY: signing.privateKey,
    RELAY_SIGNING_PUBLIC_KEY: signing.publicKey,
    CLERK_FRONTEND_API: "clerk.example.com",
    CLERK_CLI_CLIENT_ID: "cli",
    CLERK_DESKTOP_CLIENT_ID: "desktop",
    CLOUDFLARE_ACCOUNT_ID: "account",
    CLOUDFLARE_ZONE_ID: "zone",
    CLOUDFLARE_API_TOKEN: "unused",
    TUNNEL_BASE_DOMAIN: "example.net",
    CLERK_SECRET_KEY: "sk_test_example",
  };
  const config = async (env: Env) => worker.fetch(new Request(`${ISSUER}/v1/config`), env, { waitUntil: () => {} });
  assert.equal((await config({ ...base, PLAN_LINK_LIMITS: " user:plus=5 , org:team=25 " })).status, 200);
  assert.equal((await config({ ...base, PLAN_LINK_LIMITS: " " })).status, 200);
  for (const malformed of ["plus=5", "user:plus", "user:plus=five", "team:plus=5", "user:plus=-1", "user:plus=5,", "user:plus=5,user:plus=6", "user:a b=5", `user:plus=${MAX_LINKS_PER_OWNER}`]) {
    await assert.rejects(config({ ...base, PLAN_LINK_LIMITS: malformed }), /PLAN_LINK_LIMITS/, malformed);
  }
  const { CLERK_SECRET_KEY: _, ...withoutKey } = base;
  await assert.rejects(config({ ...withoutKey, PLAN_LINK_LIMITS: "user:plus=5" }), /CLERK_SECRET_KEY/);
});

test("FREE_LINK_CEILING is a whole number above 0, or unset; anything else stops the relay", async (t) => {
  const signing = await generateSigningKeyPair();
  const base: Env = {
    DB: sqliteD1(),
    RELAY_ISSUER: ISSUER,
    RELAY_SIGNING_PRIVATE_KEY: signing.privateKey,
    RELAY_SIGNING_PUBLIC_KEY: signing.publicKey,
    CLERK_FRONTEND_API: "clerk.example.com",
    CLERK_CLI_CLIENT_ID: "cli",
    CLERK_DESKTOP_CLIENT_ID: "desktop",
    CLOUDFLARE_ACCOUNT_ID: "account",
    CLOUDFLARE_ZONE_ID: "zone",
    CLOUDFLARE_API_TOKEN: "unused",
    TUNNEL_BASE_DOMAIN: "example.net",
  };
  const config = async (env: Env) => worker.fetch(new Request(`${ISSUER}/v1/config`), env, { waitUntil: () => {} });
  for (const value of [" 500 ", " ", "1000000000"]) assert.equal((await config({ ...base, FREE_LINK_CEILING: value })).status, 200, value);
  for (const malformed of ["0", "-1", "2.5", "many", "1e3", "05"]) {
    await assert.rejects(config({ ...base, FREE_LINK_CEILING: malformed }), /FREE_LINK_CEILING: .* isn't a whole number above 0/, malformed);
  }
  await assert.rejects(config({ ...base, FREE_LINK_CEILING: "9".repeat(20) }), /FREE_LINK_CEILING: .* is too large/);

  // The value set on the Worker is the one the relay holds links to; its sweep reports it.
  const logged = t.mock.method(console, "log", () => {});
  await worker.scheduled(null, { ...base, FREE_LINK_CEILING: "7" });
  assert.deepEqual(JSON.parse(String(logged.mock.calls[0]?.arguments[0])).sweep.links, { total: 0, ceiling: 7, nearCeiling: false });
});

test("PLANS_URL is named in /v1/config when it's an https URL with no username or password, absent when unset, and anything else stops the relay", async () => {
  const signing = await generateSigningKeyPair();
  const base: Env = {
    DB: sqliteD1(),
    RELAY_ISSUER: ISSUER,
    RELAY_SIGNING_PRIVATE_KEY: signing.privateKey,
    RELAY_SIGNING_PUBLIC_KEY: signing.publicKey,
    CLERK_FRONTEND_API: "clerk.example.com",
    CLERK_CLI_CLIENT_ID: "cli",
    CLERK_DESKTOP_CLIENT_ID: "desktop",
    CLOUDFLARE_ACCOUNT_ID: "account",
    CLOUDFLARE_ZONE_ID: "zone",
    CLOUDFLARE_API_TOKEN: "unused",
    TUNNEL_BASE_DOMAIN: "example.net",
  };
  const plansUrl = async (value: string | undefined) => {
    const response = await worker.fetch(new Request(`${ISSUER}/v1/config`), value === undefined ? base : { ...base, PLANS_URL: value }, { waitUntil: () => {} });
    const config = Schema.decodeUnknownSync(RelayConfig)(await response.json());
    return config.plansUrl;
  };
  assert.equal(await plansUrl(" https://example.com/plans "), "https://example.com/plans");
  assert.equal(await plansUrl(undefined), undefined);
  assert.equal(await plansUrl(" "), undefined);
  for (const malformed of ["http://example.com/plans", "example.com/plans", "javascript:alert(1)", `https://example.com/${"a".repeat(2048)}`]) {
    await assert.rejects(plansUrl(malformed), /PLANS_URL: .* isn't an https URL/, malformed);
  }
  await assert.rejects(plansUrl("https://user:pass@example.com/plans"), /PLANS_URL: .* has a username or password/);
});
