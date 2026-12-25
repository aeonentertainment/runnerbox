import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalModelError } from "@runnerbox/contracts";
import { classify, type Lookup, resolveTarget } from "./address.ts";

const resolvesTo =
  (...addresses: ReadonlyArray<string>): Lookup =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
const reasonOf = (result: Awaited<ReturnType<typeof resolveTarget>>) => (result instanceof LocalModelError ? result.reason : result.addressClass);

test("loopback is this machine; private, CGNAT and unique-local are the owner's network; everything else is refused", () => {
  assert.deepEqual(["127.0.0.1", "127.8.9.1", "::1", "::ffff:127.0.0.1"].map(classify), ["loopback", "loopback", "loopback", "loopback"]);
  assert.deepEqual(["10.1.2.3", "172.20.0.5", "192.168.1.20", "100.101.102.103", "fd7a:115c:a1e0::1"].map(classify), ["private", "private", "private", "private", "private"]);
  const refused = ["8.8.8.8", "203.0.113.9", "169.254.169.254", "100.100.100.200", "fd00:ec2::254", "fd20:ce::254", "fe80::1", "0.0.0.0", "224.0.0.251", "255.255.255.255", "::ffff:8.8.8.8", "::ffff:169.254.169.254", "64:ff9b::808:808", "2001:db8::1", "not-an-ip"];
  assert.deepEqual(refused.map(classify), refused.map(() => "refused"));
});

test("an address on the owner's network needs their confirmation, and loopback doesn't", async () => {
  assert.equal(reasonOf(await resolveTarget("http://127.0.0.1:11434", false)), "loopback");
  assert.equal(reasonOf(await resolveTarget("http://192.168.1.20:11434", false)), "needs_lan");
  assert.equal(reasonOf(await resolveTarget("https://192.168.1.20:11434", true)), "private");
  assert.equal(reasonOf(await resolveTarget("http://studio.local:1234", true, resolvesTo("192.168.1.30"))), "private");
});

test("a hostname is resolved once, an allowed address is picked, and requests go to that one", async () => {
  assert.equal(reasonOf(await resolveTarget("http://models.example:8000", true, resolvesTo("203.0.113.9"))), "address_refused");
  // A home network's name with a public IPv6 address beside its LAN one: the LAN one is pinned.
  const home = await resolveTarget("http://studio.local:1234", true, resolvesTo("2001:db8::5", "192.168.1.30"));
  assert.ok(!(home instanceof LocalModelError));
  assert.equal(home.address, "192.168.1.30");
  assert.equal(reasonOf(await resolveTarget("http://metadata.example", true, resolvesTo("169.254.169.254"))), "address_refused");
  // A Mac's .local name carries its link-local address beside its LAN one: the LAN one is used.
  const studio = await resolveTarget("http://studio.local:1234", true, resolvesTo("fe80::1c2b:3a4d:5e6f:7a8b", "192.168.1.30"));
  assert.ok(!(studio instanceof LocalModelError));
  assert.equal(studio.address, "192.168.1.30");
  const target = await resolveTarget("http://localhost:11434", false, resolvesTo("::1", "127.0.0.1"));
  assert.ok(!(target instanceof LocalModelError));
  assert.deepEqual([target.address, target.hostname, target.port, target.url], ["::1", "localhost", 11434, "http://localhost:11434"]);
});

test("an address is only a scheme, a host and a port: no credentials, path or query", async () => {
  for (const url of ["http://user:pass@127.0.0.1:11434", "http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/?model=x", "http://127.0.0.1:11434#x", "ftp://127.0.0.1", "file:///etc/passwd"]) {
    assert.equal(reasonOf(await resolveTarget(url, true)), "address_refused", url);
  }
});
