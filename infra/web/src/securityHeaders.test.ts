import assert from "node:assert/strict";
import { test } from "node:test";
import { readHostInputs } from "./hostInputs.ts";
import { contentSecurityPolicy, headersFile } from "./securityHeaders.ts";

const inputs = readHostInputs({ relayUrl: "https://relay.example.com/", clerkFrontendApi: "clerk.example.com", tunnelDomain: "example.net" });
const directives = new Map(contentSecurityPolicy(inputs).split("; ").map((directive) => {
  const [name = "", ...sources] = directive.split(" ");
  return [name, sources];
}));
// `_headers` read back as path -> header -> value.
const rules = new Map(headersFile(inputs).trimEnd().split(/\n(?=\/)/).map((rule) => {
  const [path = "", ...lines] = rule.split("\n");
  return [path, new Map(lines.map((line) => [line.slice(2, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]))];
}));

test("the page reaches the relay, Clerk, the tunnel hostnames, any HTTPS or WSS host and this machine's loopback, runs only its own scripts and Clerk's bot check, starts no worker, and can't be framed", () => {
  assert.deepEqual(directives.get("connect-src"), [
    "'self'", "https://relay.example.com", "https://clerk.example.com", "https://*.example.net", "wss://*.example.net",
    "https:", "wss:", "http://127.0.0.1:*", "ws://127.0.0.1:*", "http://localhost:*", "ws://localhost:*",
  ]);
  assert.deepEqual(directives.get("script-src"), ["'self'", "https://challenges.cloudflare.com"]);
  assert.deepEqual(directives.get("frame-src"), ["https://challenges.cloudflare.com"]);
  assert.deepEqual(directives.get("worker-src"), ["'none'"]);
  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  assert.deepEqual(directives.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("base-uri"), ["'none'"]);
});

test("every response carries the headers, the page and config.json are checked on every load, and hashed assets are kept", () => {
  const everywhere = rules.get("/*");
  assert.equal(everywhere?.get("Content-Security-Policy"), contentSecurityPolicy(inputs));
  assert.equal(everywhere?.get("X-Content-Type-Options"), "nosniff");
  assert.equal(everywhere?.get("Referrer-Policy"), "no-referrer");
  assert.equal(everywhere?.get("Cross-Origin-Resource-Policy"), "same-origin");
  assert.equal(everywhere?.has("Cache-Control"), false);
  for (const path of ["/", "/index.html", "/config.json"]) assert.equal(rules.get(path)?.get("Cache-Control"), "no-cache", path);
  assert.equal(rules.get("/assets/*")?.get("Cache-Control"), "public, max-age=31536000, immutable");
});

test("a value that isn't a plain https origin or hostname is refused, so nothing can be slipped into the policy", () => {
  const relays = ["http://relay.example.com", "https://relay.example.com/v1", "https://relay.example.com:8443", "https://user:pass@relay.example.com", "https://relay.example.com?x=1", "relay.example.com", "https://*.example.com"];
  for (const relayUrl of relays) assert.throws(() => readHostInputs({ relayUrl, clerkFrontendApi: "clerk.example.com", tunnelDomain: "example.net" }), relayUrl);
  const hosts = ["https://clerk.example.com", "*.example.net", "example.net; script-src *", "example.net 'unsafe-eval'", "Example.net", "localhost", ""];
  for (const host of hosts) {
    assert.throws(() => readHostInputs({ relayUrl: "https://relay.example.com", clerkFrontendApi: host, tunnelDomain: "example.net" }), host);
    assert.throws(() => readHostInputs({ relayUrl: "https://relay.example.com", clerkFrontendApi: "clerk.example.com", tunnelDomain: host }), host);
  }
  // A punycode top-level domain is a hostname like any other.
  assert.equal(readHostInputs({ relayUrl: "https://relay.example.com", clerkFrontendApi: "clerk.example.com", tunnelDomain: "example.xn--p1ai" }).tunnelDomain, "example.xn--p1ai");
});
