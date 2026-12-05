import assert from "node:assert/strict";
import { test } from "node:test";
import { pairableAddress, readPairingLink } from "./pairingLink.ts";

const CODE = "ABCDE-FGHJK-LMNPQ-RSTUV";
const link = (fragment: string, path = "/pair") => `https://app.example.com${path}#${fragment}`;

test("a link fills in an HTTPS server, or one on this machine, and its code", () => {
  assert.deepEqual(readPairingLink(link(`address=${encodeURIComponent("https://example.com/")}&code=${CODE}`), "/"), { address: "https://example.com", code: CODE });
  assert.deepEqual(readPairingLink(link(`address=${encodeURIComponent("http://127.0.0.1:4517")}&code=${CODE}`), "/"), { address: "http://127.0.0.1:4517", code: CODE });
});

test("anything else is no link: another path, plain HTTP off this machine or to a loopback the page's CSP doesn't list, a script or credentials in the address, or an odd code", () => {
  const refused = [
    link(`address=https://example.com&code=${CODE}`, "/settings"),
    link(`address=http://example.com&code=${CODE}`),
    link(`address=${encodeURIComponent("http://[::1]:4517")}&code=${CODE}`),
    link(`address=javascript:alert(1)&code=${CODE}`),
    link(`address=${encodeURIComponent("https://user:pass@example.com")}&code=${CODE}`),
    link("address=https://example.com&code=<script>"),
    link("address=https://example.com"),
    link(`code=${CODE}`),
  ];
  for (const href of refused) assert.equal(readPairingLink(href, "/"), null, href);
});

test("a typed address goes by the link's rule", () => {
  assert.equal(pairableAddress(" https://example.com/path "), "https://example.com");
  assert.equal(pairableAddress("http://localhost:4517"), "http://localhost:4517");
  for (const typed of ["http://example.com", "http://[::1]:4517", "example.com", "ftp://example.com"]) assert.equal(pairableAddress(typed), null, typed);
});

// The link `runnerbox pair --address https://example.com --app https://app.example.com` prints, as
// the server's `pairingLink.test.ts` builds it, so the two sides can't drift apart.
test("the link the CLI prints reads back as its address and code", () => {
  const printed = "https://app.example.com/pair#address=https%3A%2F%2Fexample.com&code=ABCDE-FGHJK-LMNPQ-RSTUV";
  assert.deepEqual(readPairingLink(printed, "/"), { address: "https://example.com", code: "ABCDE-FGHJK-LMNPQ-RSTUV" });
});
