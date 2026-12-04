import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { clerkIdentity } from "./identity.ts";

// A stand-in for a Clerk instance's JWKS, with tokens signed here as Clerk would sign them.
async function stubClerk() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/.well-known/jwks.json") return void response.end(JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" }] }));
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sub: "user_from_userinfo" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = (claims: Record<string, unknown>) =>
    new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(base).setSubject("user_alice").setIssuedAt().setExpirationTime("5m").sign(privateKey);
  return { base, token, requests, close: () => server.close() };
}

const RELAY = "https://relay.example.com";
const APP = "https://app.example.com";

test("only a Clerk JWT issued to the relay's own clients counts, and opaque tokens are refused", async () => {
  const clerk = await stubClerk();
  try {
    const identity = clerkIdentity({ frontendApi: clerk.base, clientIds: ["cli", "desktop"] });
    assert.deepEqual(await identity.verify(await clerk.token({ client_id: "cli" })), { userId: "user_alice", via: "oauth" });
    assert.deepEqual(await identity.verify(await clerk.token({ azp: "desktop" })), { userId: "user_alice", via: "oauth" });
    assert.equal(await identity.verify(await clerk.token({ client_id: "another-app" })), null, "another app's token on the same Clerk instance");
    assert.equal(await identity.verify(await clerk.token({})), null, "a token naming no client");
    assert.equal(await identity.verify("opaque-oauth-token"), null);
    // A relay without the hosted web app refuses even a token shaped exactly like its sign-in.
    assert.equal(await identity.verify(await clerk.token({ azp: APP, aud: RELAY })), null);
    assert.ok(!clerk.requests.some((url) => url.includes("userinfo")), "no fallback to userinfo");
  } finally {
    clerk.close();
  }
});

test("a browser sign-in counts only from a listed origin, with the relay as its audience, from this Clerk instance", async () => {
  const clerk = await stubClerk();
  const other = await stubClerk();
  try {
    const identity = clerkIdentity({ frontendApi: clerk.base, clientIds: ["cli", "desktop"], browser: { audience: RELAY, origins: [APP] } });
    assert.deepEqual(await identity.verify(await clerk.token({ azp: APP, aud: RELAY })), { userId: "user_alice", via: "browser" });
    assert.equal(await identity.verify(await clerk.token({ azp: APP })), null, "the app's ordinary session token, which has no aud");
    assert.equal(await identity.verify(await clerk.token({ azp: APP, aud: "https://other-relay.example.com" })), null, "a template for another relay");
    assert.equal(await identity.verify(await clerk.token({ azp: "https://evil.example.com", aud: RELAY })), null, "an origin not on the list");
    assert.equal(await identity.verify(await clerk.token({ aud: RELAY })), null, "no origin at all");
    assert.equal(await identity.verify(await clerk.token({ client_id: "another-app", azp: APP, aud: RELAY })), null, "another OAuth app's token");
    assert.equal(await identity.verify(await other.token({ azp: APP, aud: RELAY })), null, "another Clerk application's token");
    // The OAuth clients still sign in as before.
    assert.deepEqual(await identity.verify(await clerk.token({ client_id: "cli" })), { userId: "user_alice", via: "oauth" });
  } finally {
    clerk.close();
    other.close();
  }
});
