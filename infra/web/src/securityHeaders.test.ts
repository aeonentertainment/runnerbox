import assert from "node:assert/strict";
import { test } from "node:test";
import { type HostInputs, readHostInputs } from "./hostInputs.ts";
import { contentSecurityPolicy, headersFile } from "./securityHeaders.ts";
import { servedHeaders } from "./testing/cloudflareHeaders.ts";

const withRelay = readHostInputs({ relayUrl: "https://relay.example.com/" });
const pairingOnly = readHostInputs({ relayUrl: undefined });
const directivesOf = (inputs: HostInputs) =>
  new Map(contentSecurityPolicy(inputs).split("; ").map((directive) => {
    const [name = "", ...sources] = directive.split(" ");
    return [name, sources];
  }));
// What Cloudflare serves at a path under the site's `_headers`.
const servedAt = (inputs: HostInputs, path: string) => servedHeaders(headersFile(inputs), path);

test("the page reaches any HTTPS or WSS host and this machine's loopback, runs only its own scripts and, with a relay, Clerk's bot check and fraud protection, Stripe's checkout and Clerk's timer worker, and can't be framed", () => {
  const directives = directivesOf(withRelay);
  assert.deepEqual(directives.get("connect-src"), ["'self'", "https:", "wss:", "http://127.0.0.1:*", "ws://127.0.0.1:*", "http://localhost:*", "ws://localhost:*"]);
  assert.deepEqual(directives.get("script-src"), ["'self'", "https://challenges.cloudflare.com", "https://*.protect.clerk.com", "https://js.stripe.com", "https://*.js.stripe.com"]);
  assert.deepEqual(directives.get("frame-src"), ["https://challenges.cloudflare.com", "https://*.protect.clerk.com", "https://js.stripe.com", "https://*.js.stripe.com", "https://hooks.stripe.com"]);
  assert.deepEqual(directives.get("img-src"), ["'self'", "data:", "blob:", "https://img.clerk.com"]);
  assert.deepEqual(directives.get("worker-src"), ["blob:"]);
  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  assert.deepEqual(directives.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("base-uri"), ["'none'"]);
});

test("with no relay, nothing of Clerk's is let in: no Turnstile, Clerk protection or Stripe script or frame, no Clerk images, no worker, and no popups kept in touch", () => {
  const directives = directivesOf(pairingOnly);
  assert.deepEqual(directives.get("connect-src"), directivesOf(withRelay).get("connect-src"));
  assert.deepEqual(directives.get("script-src"), ["'self'"]);
  assert.deepEqual(directives.get("frame-src"), ["'none'"]);
  assert.deepEqual(directives.get("img-src"), ["'self'", "data:", "blob:"]);
  assert.deepEqual(directives.get("worker-src"), ["'none'"]);
  assert.equal(servedAt(pairingOnly, "/").get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(servedAt(withRelay, "/").get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
});

test("every response carries the headers, the fallback's deep links included", () => {
  for (const path of ["/", "/index.html", "/settings/connections", "/config.json", "/assets/index-abc.js"]) {
    const served = servedAt(withRelay, path);
    assert.equal(served.get("Content-Security-Policy"), contentSecurityPolicy(withRelay), path);
    assert.equal(served.get("X-Content-Type-Options"), "nosniff", path);
    assert.equal(served.get("Referrer-Policy"), "no-referrer", path);
    assert.equal(served.get("Cross-Origin-Resource-Policy"), "same-origin", path);
  }
});

test("every page, any deep link and config.json are checked on every load and never rewritten by the edge, and hashed assets are kept with one Cache-Control", () => {
  for (const inputs of [withRelay, pairingOnly]) {
    for (const path of ["/", "/index.html", "/settings/connections", "/a/b/c", "/config.json"]) assert.equal(servedAt(inputs, path).get("Cache-Control"), "no-cache, no-transform", path);
    assert.equal(servedAt(inputs, "/assets/index-abc.js").get("Cache-Control"), "public, max-age=31536000, immutable");
  }
});

test("a relay that isn't a plain https origin is refused", () => {
  const relays = ["http://relay.example.com", "https://relay.example.com/v1", "https://relay.example.com:8443", "https://user:pass@relay.example.com", "https://relay.example.com?x=1", "relay.example.com", "https://*.example.com", ""];
  for (const relayUrl of relays) assert.throws(() => readHostInputs({ relayUrl }), relayUrl);
  // A punycode top-level domain is a hostname like any other.
  assert.equal(readHostInputs({ relayUrl: "https://relay.example.xn--p1ai" }).relayUrl, "https://relay.example.xn--p1ai");
});
