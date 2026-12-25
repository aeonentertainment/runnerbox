import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOrigin, pairableAddress, pairingLink, readPairingLink } from "./pairingLink.ts";

const CODE = "ABCDE-FGHJK-LMNPQ-RSTUV";

test("a link made for a server and code reads back as the same, at the app's root", () => {
  for (const address of ["https://example.com", "https://example.com:8443", "http://127.0.0.1:4517", "http://localhost:4517"]) {
    assert.deepEqual(readPairingLink(pairingLink("https://app.example.com", { address, code: CODE }), "/"), { address, code: CODE }, address);
  }
});

test("a page to open once paired comes back only when it's a path on the app's own origin", () => {
  const read = (to: string) => readPairingLink(pairingLink("http://127.0.0.1:4517", { address: "http://127.0.0.1:4517", code: CODE, to }), "/")?.to;
  assert.equal(read("/runs?repo=owner%2Fname"), "/runs?repo=owner%2Fname");
  for (const to of ["//example.com/runs", "https://example.com", "/\\example.com", "/runs#x", "javascript:alert(1)", `/${"a".repeat(300)}`]) assert.equal(read(to), undefined, to);
});

test("anything else is no link: another path, an address the page can't pair with, or an odd code", () => {
  const link = (fragment: string, path = "/pair") => `https://app.example.com${path}#${fragment}`;
  const refused = [
    link(`address=https://example.com&code=${CODE}`, "/settings"),
    link(`address=https://example.com&code=${CODE}`, "/runnerbox/pair"),
    link(`address=http://example.com&code=${CODE}`),
    link(`address=${encodeURIComponent("http://[::1]:4517")}&code=${CODE}`),
    link(`address=javascript:alert(1)&code=${CODE}`),
    link(`address=${encodeURIComponent("https://user:pass@example.com")}&code=${CODE}`),
    link(`address=${encodeURIComponent("https://example.com/runnerbox")}&code=${CODE}`),
    link("address=https://example.com&code=<script>"),
    link("address=https://example.com"),
    link(`code=${CODE}`),
  ];
  for (const href of refused) assert.equal(readPairingLink(href, "/"), null, href);
});

test("a typed address and the app's own URL go by one rule: an HTTPS origin alone, or plain HTTP on this machine", () => {
  assert.equal(pairableAddress(" https://example.com/ "), "https://example.com");
  assert.equal(pairableAddress("http://localhost:4517"), "http://localhost:4517");
  const problems: ReadonlyArray<[string, string]> = [
    ["example.com", "not_a_url"],
    ["ftp://example.com", "not_https"],
    ["http://example.com", "not_https"],
    ["http://[::1]:4517", "not_https"],
    ["https://user:pass@example.com", "credentials"],
    ["https://example.com/runnerbox", "not_an_origin"],
    ["https://example.com/?a=1", "not_an_origin"],
    ["https://example.com/#a", "not_an_origin"],
  ];
  for (const [value, problem] of problems) assert.deepEqual(checkOrigin(value), { problem }, value);
});
