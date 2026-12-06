import assert from "node:assert/strict";
import { test } from "node:test";
import { type HostInputs, readHostInputs } from "./hostInputs.ts";
import { contentSecurityPolicy, headersFile } from "./securityHeaders.ts";

const withRelay = readHostInputs({ relayUrl: "https://relay.example.com/" });
const pairingOnly = readHostInputs({ relayUrl: undefined });
const directivesOf = (inputs: HostInputs) =>
  new Map(contentSecurityPolicy(inputs).split("; ").map((directive) => {
    const [name = "", ...sources] = directive.split(" ");
    return [name, sources];
  }));
// `_headers` read back as path -> header -> value.
const rulesOf = (inputs: HostInputs) =>
  new Map(headersFile(inputs).trimEnd().split(/\n(?=\/)/).map((rule) => {
    const [path = "", ...lines] = rule.split("\n");
    return [path, new Map(lines.map((line) => [line.slice(2, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]))];
  }));

test("the page reaches any HTTPS or WSS host and this machine's loopback, runs only its own scripts and, with a relay, Clerk's bot check and timer worker, and can't be framed", () => {
  const directives = directivesOf(withRelay);
  assert.deepEqual(directives.get("connect-src"), ["'self'", "https:", "wss:", "http://127.0.0.1:*", "ws://127.0.0.1:*", "http://localhost:*", "ws://localhost:*"]);
  assert.deepEqual(directives.get("script-src"), ["'self'", "https://challenges.cloudflare.com"]);
  assert.deepEqual(directives.get("frame-src"), ["https://challenges.cloudflare.com"]);
  assert.deepEqual(directives.get("img-src"), ["'self'", "data:", "blob:", "https://img.clerk.com"]);
  assert.deepEqual(directives.get("worker-src"), ["blob:"]);
  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  assert.deepEqual(directives.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("base-uri"), ["'none'"]);
});

test("with no relay, nothing of Clerk's is let in: no Turnstile script or frame, no Clerk images, no worker, and no popups kept in touch", () => {
  const directives = directivesOf(pairingOnly);
  assert.deepEqual(directives.get("connect-src"), directivesOf(withRelay).get("connect-src"));
  assert.deepEqual(directives.get("script-src"), ["'self'"]);
  assert.deepEqual(directives.get("frame-src"), ["'none'"]);
  assert.deepEqual(directives.get("img-src"), ["'self'", "data:", "blob:"]);
  assert.deepEqual(directives.get("worker-src"), ["'none'"]);
  assert.equal(rulesOf(pairingOnly).get("/*")?.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(rulesOf(withRelay).get("/*")?.get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
});

test("every response carries the headers, the page and config.json are checked on every load, and hashed assets are kept", () => {
  const rules = rulesOf(withRelay);
  const everywhere = rules.get("/*");
  assert.equal(everywhere?.get("Content-Security-Policy"), contentSecurityPolicy(withRelay));
  assert.equal(everywhere?.get("X-Content-Type-Options"), "nosniff");
  assert.equal(everywhere?.get("Referrer-Policy"), "no-referrer");
  assert.equal(everywhere?.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(everywhere?.has("Cache-Control"), false);
  for (const path of ["/", "/index.html", "/config.json"]) assert.equal(rules.get(path)?.get("Cache-Control"), "no-cache", path);
  assert.equal(rules.get("/assets/*")?.get("Cache-Control"), "public, max-age=31536000, immutable");
});

test("a relay that isn't a plain https origin is refused", () => {
  const relays = ["http://relay.example.com", "https://relay.example.com/v1", "https://relay.example.com:8443", "https://user:pass@relay.example.com", "https://relay.example.com?x=1", "relay.example.com", "https://*.example.com", ""];
  for (const relayUrl of relays) assert.throws(() => readHostInputs({ relayUrl }), relayUrl);
  // A punycode top-level domain is a hostname like any other.
  assert.equal(readHostInputs({ relayUrl: "https://relay.example.xn--p1ai" }).relayUrl, "https://relay.example.xn--p1ai");
});
