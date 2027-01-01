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
  // Before 10:00 dns-sd pads the hour with a space.
  assert.deepEqual(readDnsSdLine(" 6:20:31.038  Add        2  15 local.               _runnerbox._tcp.     example"), { kind: "add", where: "15", instance: "example" });
  assert.equal(readDnsSdLine("20:48:33.185  Add        2   4 local.               _ssh._tcp.           example"), null);
  // Anything out of dns-sd's columns is no line of its: a name's tail after a newline, loosely spaced.
  for (const forged of ["Add 2 4 local. _runnerbox._tcp. other", "20:48:33.185 Add 2 4 local. _runnerbox._tcp. other", "20:48:33.185  Add        2   4 local.  _runnerbox._tcp.     other", "x20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     other"]) {
    assert.equal(readDnsSdLine(forged), null, forged);
  }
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

  // Two spellings of one name are one host, which stays until both go.
  const spellings = foundHosts();
  spellings.apply({ kind: "add", where: "4", instance: "Example" });
  spellings.apply({ kind: "add", where: "4", instance: "example" });
  assert.equal(spellings.apply({ kind: "remove", where: "4", instance: "Example" }), false);
  assert.deepEqual(spellings.hosts(), ["example.local"]);
  assert.equal(spellings.apply({ kind: "remove", where: "4", instance: "example" }), true);

  const flooded = foundHosts();
  for (let index = 0; index < MOST + 10; index++) flooded.apply({ kind: "add", where: "4", instance: `example${index}` });
  assert.equal(flooded.hosts().length, MOST);
});

test("serve's own announcement, as macOS's dns-sd and Linux's avahi-browse printed it, is found and goes", () => {
  const found = foundHosts();
  const lines = [
    readDnsSdLine("21:27:48.732  Add        2   1 local.               _runnerbox._tcp.     example"),
    readAvahiLine("+;eth0;IPv4;example;_runnerbox._tcp;local"),
  ];
  for (const event of lines) {
    assert.ok(event !== null);
    found.apply(event);
  }
  assert.deepEqual(found.hosts(), ["example.local"]);
  found.apply(readDnsSdLine("21:27:54.852  Rmv        0   1 local.               _runnerbox._tcp.     example")!);
  found.apply(readAvahiLine("-;eth0;IPv4;example;_runnerbox._tcp;local")!);
  assert.deepEqual(found.hosts(), []);
});
