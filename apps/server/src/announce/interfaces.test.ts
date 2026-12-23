import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { test } from "node:test";
import { announceInterfaces, isPrivateIpv4, type LinkFacts } from "./interfaces.ts";

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({ address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal, cidr: `${address}/24` });
const v6 = (address: string): NetworkInterfaceInfo => ({ address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/64`, scopeid: 0 });
const UP = 0x1 | 0x40 | 0x1000;

test("on Linux only a device-backed, running, multicast interface with a private address is announced on", () => {
  const interfaces = {
    lo: [v4("127.0.0.1", true)],
    eth0: [v4("192.168.1.10"), v6("2001:db8::10")],
    wlan0: [v4("10.0.0.5")],
    virbr0: [v4("192.168.122.1")],
    vnet3: [v4("192.168.122.50")],
    docker0: [v4("172.17.0.1")],
    "br-0123456789ab": [v4("172.18.0.1")],
    veth1a2b3c: [v4("172.19.0.1")],
    tailscale0: [v4("100.101.102.103")],
    wg0: [v4("10.8.0.1")],
    eth1: [v4("203.0.113.7")],
    eth2: [v4("192.168.2.10")],
    eth3: [v4("192.168.3.10")],
    eth4: [v6("2001:db8::4")],
  };
  // What sysfs says: bridges, veths, tunnels and VPNs have no device; eth2 is down, eth3 takes no multicast.
  const links: Record<string, LinkFacts> = {
    eth0: { physical: true, flags: UP },
    wlan0: { physical: true, flags: UP },
    eth1: { physical: true, flags: UP },
    eth2: { physical: true, flags: 0x1000 },
    eth3: { physical: true, flags: 0x1 | 0x40 },
    eth4: { physical: true, flags: UP },
    virbr0: { physical: false, flags: UP },
    vnet3: { physical: false, flags: UP },
    docker0: { physical: false, flags: UP },
    "br-0123456789ab": { physical: false, flags: UP },
    veth1a2b3c: { physical: false, flags: UP },
    tailscale0: { physical: false, flags: UP },
    wg0: { physical: false, flags: UP },
  };
  assert.deepEqual(announceInterfaces("linux", interfaces, (name) => links[name] ?? null), ["eth0", "wlan0"]);
});

test("on Linux an interface whose facts can't be read is left out", () => {
  assert.deepEqual(announceInterfaces("linux", { eth0: [v4("192.168.1.10")] }, () => null), []);
});

test("on macOS only the built-in en ports with a private address are announced on", () => {
  const interfaces = {
    lo0: [v4("127.0.0.1", true)],
    en0: [v4("192.168.1.20")],
    en1: [v6("2001:db8::1")],
    en5: [v4("169.254.10.10")],
    bridge100: [v4("192.168.64.1")],
    vmenet0: [v4("192.168.64.2")],
    utun4: [v4("100.64.0.9")],
    awdl0: [v6("2001:db8::2")],
  };
  assert.deepEqual(announceInterfaces("darwin", interfaces, () => null), ["en0"]);
});

test("no other platform announces", () => {
  assert.deepEqual(announceInterfaces("win32", { Ethernet: [v4("192.168.1.30")] }, () => ({ physical: true, flags: UP })), []);
});

test("only RFC 1918 addresses count as private", () => {
  assert.deepEqual(["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.0.1"].map(isPrivateIpv4), [true, true, true, true]);
  assert.deepEqual(["172.32.0.1", "100.64.0.1", "169.254.1.1", "8.8.8.8", "192.169.0.1", "10.0.0", "x"].map(isPrivateIpv4), [false, false, false, false, false, false, false]);
});
