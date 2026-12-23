import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { test } from "node:test";
import { announceInterfaces, isPrivateIpv4, type LinkFacts } from "./interfaces.ts";

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({ address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal, cidr: `${address}/24` });
const v6 = (address: string): NetworkInterfaceInfo => ({ address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/64`, scopeid: 0 });
// As sysfs reads on Linux 6.8: a live NIC's `flags` is 0x1003 (up, broadcast, multicast). sysfs
// never shows the running flag; `operstate` says whether the link is up.
const LIVE = { flags: 0x1003, operstate: "up" };

test("on Linux only a device-backed port that's up, takes multicast and holds only private IPv4 is announced on", () => {
  const interfaces = {
    lo: [v4("127.0.0.1", true)],
    eth0: [v4("192.168.1.10"), v6("2001:db8::10")],
    wlan0: [v4("10.0.0.5")],
    virbr0: [v4("192.168.122.1")],
    vnet3: [v4("192.168.122.50")],
    docker0: [v4("172.17.0.1")],
    "br-0123456789ab": [v4("172.18.0.1")],
    veth1a2b3c: [v4("172.19.0.1")],
    bond0: [v4("192.168.4.10")],
    "eth0.10": [v4("192.168.10.10")],
    tailscale0: [v4("100.101.102.103")],
    wg0: [v4("10.8.0.1")],
    eth1: [v4("203.0.113.7")],
    eth2: [v4("192.168.2.10")],
    eth3: [v4("192.168.3.10")],
    eth4: [v6("2001:db8::4")],
    eth5: [v4("192.168.5.10"), v4("198.51.100.5")],
  };
  // What sysfs says: bridges, bonds, VLANs, veths, tunnels and VPNs have no device; eth2's link is
  // down; eth3 takes no multicast.
  const links: Record<string, LinkFacts> = {
    eth0: { physical: true, ...LIVE },
    wlan0: { physical: true, ...LIVE },
    eth1: { physical: true, ...LIVE },
    eth2: { physical: true, flags: 0x1003, operstate: "down" },
    eth3: { physical: true, flags: 0x3, operstate: "up" },
    eth4: { physical: true, ...LIVE },
    eth5: { physical: true, ...LIVE },
    virbr0: { physical: false, ...LIVE },
    vnet3: { physical: false, ...LIVE },
    docker0: { physical: false, ...LIVE },
    "br-0123456789ab": { physical: false, ...LIVE },
    veth1a2b3c: { physical: false, ...LIVE },
    bond0: { physical: false, ...LIVE },
    "eth0.10": { physical: false, ...LIVE },
    tailscale0: { physical: false, flags: 0x10d1, operstate: "unknown" },
    wg0: { physical: false, flags: 0x91, operstate: "unknown" },
  };
  assert.deepEqual(announceInterfaces("linux", interfaces, (name) => links[name] ?? null), [
    { name: "eth0", address: "192.168.1.10", netmask: "255.255.255.0" },
    { name: "wlan0", address: "10.0.0.5", netmask: "255.255.255.0" },
  ]);
});

test("on Linux a public address under a label rules out the port it's on, and a private one doesn't list it twice", () => {
  const facts = () => ({ physical: true, ...LIVE });
  assert.deepEqual(announceInterfaces("linux", { eth0: [v4("192.168.1.10")], "eth0:1": [v4("203.0.113.5")] }, facts), []);
  assert.deepEqual(
    announceInterfaces("linux", { eth0: [v4("192.168.1.10")], "eth0:1": [v4("192.168.1.11")] }, facts).map((chosen) => chosen.name),
    ["eth0"],
  );
});

test("on Linux an interface whose facts can't be read is left out", () => {
  assert.deepEqual(announceInterfaces("linux", { eth0: [v4("192.168.1.10")] }, () => null), []);
});

test("on macOS only the built-in en ports with only private IPv4 are announced on", () => {
  const interfaces = {
    lo0: [v4("127.0.0.1", true)],
    en0: [v4("192.168.1.20")],
    en1: [v6("2001:db8::1")],
    en5: [v4("169.254.10.10")],
    en6: [v4("192.168.7.2"), v4("203.0.113.9")],
    bridge100: [v4("192.168.64.1")],
    vmenet0: [v4("192.168.64.2")],
    utun4: [v4("100.64.0.9")],
  };
  assert.deepEqual(
    announceInterfaces("darwin", interfaces, () => null).map((chosen) => chosen.name),
    ["en0"],
  );
});

test("no other platform announces", () => {
  assert.deepEqual(announceInterfaces("win32", { Ethernet: [v4("192.168.1.30")] }, () => ({ physical: true, ...LIVE })), []);
});

test("only RFC 1918 addresses count as private", () => {
  assert.deepEqual(["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.0.1"].map(isPrivateIpv4), [true, true, true, true]);
  assert.deepEqual(["172.32.0.1", "100.64.0.1", "169.254.1.1", "8.8.8.8", "192.169.0.1", "10.0.0", "x"].map(isPrivateIpv4), [false, false, false, false, false, false, false]);
});
