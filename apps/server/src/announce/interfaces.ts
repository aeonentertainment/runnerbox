import type { NetworkInterfaceInfo } from "node:os";

// Which network interfaces `serve` announces on: only ones known to be a real local network, at
// home, in an office or a cafe alike, never a VM or container bridge, a VPN or tailnet, or a
// public address. The VMs run other people's CI jobs, so nothing about the host is said where
// they listen.

// What Linux says about an interface in /sys/class/net/<name>: whether a device backs it (bridges,
// bonds, VLANs, veths, tunnels and VPNs have none), its `flags` and its `operstate`.
export type LinkFacts = { readonly physical: boolean; readonly flags: number; readonly operstate: string };

// One interface to announce on, with the address and mask that say which senders are on it.
export type AnnounceInterface = { readonly name: string; readonly address: string; readonly netmask: string };

const IFF_UP = 0x1;
const IFF_MULTICAST = 0x1000;

// RFC 1918 only: a tailnet's 100.64.0.0/10, link-local and public addresses don't count.
export function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// The interface's one IPv4 address to announce from, when it has any and every one is private:
// one that also holds a public address could carry the announcement somewhere public.
const privateOnly = (infos: ReadonlyArray<NetworkInterfaceInfo>) => {
  const ipv4 = infos.filter((info) => info.family === "IPv4" && !info.internal);
  return ipv4.length > 0 && ipv4.every((info) => isPrivateIpv4(info.address)) ? ipv4[0]! : null;
};

// On Linux an interface counts when a device backs it, it's up and takes multicast, its link is up
// (`operstate`, since sysfs never shows the running flag), and every IPv4 address on it is
// private. On macOS, where the system has no such facts to read cheaply, only the built-in `en`
// ports count, with the same address rule; bridges, `vmenet`, `utun` and the rest don't. Nothing
// counts anywhere else.
export function announceInterfaces(
  platform: NodeJS.Platform,
  interfaces: Readonly<Record<string, ReadonlyArray<NetworkInterfaceInfo> | undefined>>,
  link: (name: string) => LinkFacts | null,
): ReadonlyArray<AnnounceInterface> {
  const fits = (name: string) => {
    if (platform === "darwin") return /^en\d+$/.test(name);
    if (platform !== "linux") return false;
    const facts = link(name);
    return facts !== null && facts.physical && (facts.flags & (IFF_UP | IFF_MULTICAST)) === (IFF_UP | IFF_MULTICAST) && facts.operstate === "up";
  };
  // Linux lists a labelled address (`eth0:1`) apart from its port, so the addresses are gathered
  // under the port's own name first, and a public one under any label rules the port out.
  const ports = new Map<string, NetworkInterfaceInfo[]>();
  for (const [name, infos] of Object.entries(interfaces)) {
    const port = name.split(":")[0]!;
    ports.set(port, [...(ports.get(port) ?? []), ...(infos ?? [])]);
  }
  return [...ports.keys()].sort().flatMap((name) => {
    const ipv4 = privateOnly(ports.get(name)!);
    return ipv4 !== null && fits(name) ? [{ name, address: ipv4.address, netmask: ipv4.netmask }] : [];
  });
}
