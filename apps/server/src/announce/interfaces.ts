import type { NetworkInterfaceInfo } from "node:os";

// Which network interfaces `serve` announces on: only ones known to be a real local network, never
// a VM or container bridge, a VPN or tailnet, or a public address. The VMs run other people's CI
// jobs, so nothing about the host is said where they listen.

// What Linux says about an interface in /sys/class/net/<name>: whether a device backs it (bridges,
// veths, tunnels and VPNs have none) and its flags.
export type LinkFacts = { readonly physical: boolean; readonly flags: number };

const IFF_UP = 0x1;
const IFF_RUNNING = 0x40;
const IFF_MULTICAST = 0x1000;
const WANTED_FLAGS = IFF_UP | IFF_RUNNING | IFF_MULTICAST;

// RFC 1918 only: a tailnet's 100.64.0.0/10, link-local and public addresses don't count.
export function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const hasPrivateIpv4 = (infos: ReadonlyArray<NetworkInterfaceInfo>) => infos.some((info) => !info.internal && info.family === "IPv4" && isPrivateIpv4(info.address));

// On Linux an interface counts when a device backs it, it's up, running and takes multicast, and it
// holds a private IPv4 address. On macOS, where the system has no such facts to read cheaply, only
// the built-in `en` ports with a private address count; bridges, `vmenet`, `utun` and the rest don't.
// Nothing counts anywhere else.
export function announceInterfaces(
  platform: NodeJS.Platform,
  interfaces: Readonly<Record<string, ReadonlyArray<NetworkInterfaceInfo> | undefined>>,
  link: (name: string) => LinkFacts | null,
): ReadonlyArray<string> {
  const names = Object.keys(interfaces).filter((name) => hasPrivateIpv4(interfaces[name] ?? []));
  if (platform === "darwin") return names.filter((name) => /^en\d+$/.test(name)).sort();
  if (platform !== "linux") return [];
  return names
    .filter((name) => {
      const facts = link(name);
      return facts !== null && facts.physical && (facts.flags & WANTED_FLAGS) === WANTED_FLAGS;
    })
    .sort();
}
