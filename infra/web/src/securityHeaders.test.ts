import assert from "node:assert/strict";
import { test } from "node:test";
import { readHostInputs } from "./hostInputs.ts";
import { contentSecurityPolicy, headersFile } from "./securityHeaders.ts";

const inputs = readHostInputs({ relayUrl: "https://relay.example.com/", clerkFrontendApi: "clerk.example.com", tunnelDomain: "example.net" });
const directives = new Map(contentSecurityPolicy(inputs).split("; ").map((directive) => {
  const [name = "", ...sources] = directive.split(" ");
  return [name, sources];
}));

test("the page reaches only itself, the relay, Clerk and the tunnel hostnames, runs only its own scripts and Clerk's bot check, and can't be framed", () => {
  assert.deepEqual(directives.get("connect-src"), ["'self'", "https://relay.example.com", "https://clerk.example.com", "https://*.example.net", "wss://*.example.net"]);
  assert.deepEqual(directives.get("script-src"), ["'self'", "https://challenges.cloudflare.com"]);
  assert.deepEqual(directives.get("frame-src"), ["https://challenges.cloudflare.com"]);
  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  assert.deepEqual(directives.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("base-uri"), ["'none'"]);
});

test("every response carries the headers, and config.json is never cached", () => {
  const [everywhere = "", configJson = ""] = headersFile(inputs).split("\n/config.json\n");
  assert.ok(everywhere.startsWith("/*\n"));
  for (const header of [`Content-Security-Policy: ${contentSecurityPolicy(inputs)}`, "X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer", "Cross-Origin-Opener-Policy: same-origin-allow-popups"]) {
    assert.ok(everywhere.includes(`\n  ${header}`), header);
  }
  assert.equal(configJson, "  Cache-Control: no-store\n");
});

test("a value that isn't a plain https origin or hostname is refused, so nothing can be slipped into the policy", () => {
  const relays = ["http://relay.example.com", "https://relay.example.com/v1", "https://relay.example.com:8443", "https://user:pass@relay.example.com", "https://relay.example.com?x=1", "relay.example.com", "https://*.example.com"];
  for (const relayUrl of relays) assert.throws(() => readHostInputs({ relayUrl, clerkFrontendApi: "clerk.example.com", tunnelDomain: "example.net" }), relayUrl);
  const hosts = ["https://clerk.example.com", "*.example.net", "example.net; script-src *", "example.net 'unsafe-eval'", "Example.net", "localhost", ""];
  for (const host of hosts) {
    assert.throws(() => readHostInputs({ relayUrl: "https://relay.example.com", clerkFrontendApi: host, tunnelDomain: "example.net" }), host);
    assert.throws(() => readHostInputs({ relayUrl: "https://relay.example.com", clerkFrontendApi: "clerk.example.com", tunnelDomain: host }), host);
  }
});
