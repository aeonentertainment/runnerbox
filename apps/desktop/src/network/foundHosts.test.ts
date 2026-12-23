import assert from "node:assert/strict";
import { test } from "node:test";
import { foundHosts, hostFor, MOST, readAvahiLine, readDnsSdLine } from "./foundHosts.ts";

// As `dns-sd -B _runnerbox._tcp local.` printed them on macOS.
const DNS_SD = [
  "Browsing for _runnerbox._tcp.local.",
  "DATE: ---Tue 22 Dec 2026---",
  "20:48:32.682  ...STARTING...",
  "Timestamp     A/R    Flags  if Domain               Service Type         Instance Name",
  "20:48:33.185  Add        3   4 local.               _runnerbox._tcp.     example",
  "20:48:33.185  Add        2  14 local.               _runnerbox._tcp.     example",
  "20:48:34.683  Rmv        0   4 local.               _runnerbox._tcp.     example",
];

test("dns-sd's browse lines become adds and removes, and its other lines nothing", () => {
  assert.deepEqual(DNS_SD.map(readDnsSdLine), [
    null,
    null,
    null,
    null,
    { kind: "add", where: "4", instance: "example" },
    { kind: "add", where: "14", instance: "example" },
    { kind: "remove", where: "4", instance: "example" },
  ]);
  assert.deepEqual(readDnsSdLine("20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     Office Mac (2)"), { kind: "add", where: "4", instance: "Office Mac (2)" });
  assert.equal(readDnsSdLine("20:48:33.185  Add        2   4 local.               _ssh._tcp.     example"), null);
});

test("avahi-browse's parsable lines become adds and removes", () => {
  assert.deepEqual(readAvahiLine("+;eth0;IPv4;example;_runnerbox._tcp;local"), { kind: "add", where: "eth0/IPv4", instance: "example" });
  assert.deepEqual(readAvahiLine("-;eth0;IPv4;example;_runnerbox._tcp;local"), { kind: "remove", where: "eth0/IPv4", instance: "example" });
  assert.equal(readAvahiLine("=;eth0;IPv4;example;_runnerbox._tcp;local;example.local;192.0.2.1;22;"), null);
  assert.equal(readAvahiLine("+;eth0;IPv4;example;_http._tcp;local"), null);
});

test("only a plain DNS label becomes a host, as <name>.local", () => {
  assert.equal(hostFor("example"), "example.local");
  assert.equal(hostFor("Example-2"), "example-2.local");
  for (const hostile of ["-oProxyCommand=sh", "example (2)", "a;b", "ex\\059ample", "exa.mple", "user@example", "", "x".repeat(64), "example\u202e", "ëxample", "example\n"]) {
    assert.equal(hostFor(hostile), null, JSON.stringify(hostile));
  }
});

test("a host stays while any interface announces it, and hostile or excess names never show", () => {
  const found = foundHosts();
  assert.equal(found.apply({ kind: "add", where: "4", instance: "example" }), true);
  assert.equal(found.apply({ kind: "add", where: "14", instance: "example" }), false);
  assert.equal(found.apply({ kind: "add", where: "4", instance: "-oProxyCommand=sh" }), false);
  assert.equal(found.apply({ kind: "remove", where: "4", instance: "example" }), false);
  assert.deepEqual(found.hosts(), ["example.local"]);
  assert.equal(found.apply({ kind: "remove", where: "14", instance: "example" }), true);
  assert.deepEqual(found.hosts(), []);
  assert.equal(found.apply({ kind: "remove", where: "14", instance: "example" }), false);

  const flooded = foundHosts();
  for (let index = 0; index < MOST + 10; index++) flooded.apply({ kind: "add", where: "4", instance: `example${index}` });
  assert.equal(flooded.hosts().length, MOST);
});
