import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { LocalModelError } from "@runnerbox/contracts";

// Which addresses a local model's server may be at. This machine's loopback is fine. A private,
// CGNAT or tailnet address, or a .local name, is the owner's network, which evidence may cross once
// they confirm it. Anything else is refused: public addresses, link-local and cloud metadata,
// multicast, and every IPv6 range but loopback and unique-local. Checked where each request is
// made, against the address it connects to, not only in the form.

export type AddressClass = "loopback" | "private" | "refused";

const blocks = (entries: ReadonlyArray<readonly [string, number, "ipv4" | "ipv6"]>) => {
  const list = new BlockList();
  for (const [network, prefix, type] of entries) list.addSubnet(network, prefix, type);
  return list;
};

// Checked first, so a metadata address inside an allowed range is still refused.
const REFUSED = blocks([
  ["169.254.0.0", 16, "ipv4"],
  // Alibaba Cloud's metadata service sits in CGNAT space.
  ["100.100.100.200", 32, "ipv4"],
  ["0.0.0.0", 8, "ipv4"],
  ["224.0.0.0", 3, "ipv4"],
  ["fe80::", 10, "ipv6"],
  // AWS's IPv6 metadata service sits in unique-local space.
  ["fd00:ec2::254", 128, "ipv6"],
  // NAT64 hides which IPv4 address it reaches. An IPv4-mapped address needs no rule: BlockList
  // checks it as the IPv4 address it is.
  ["64:ff9b::", 96, "ipv6"],
]);
const LOOPBACK = blocks([
  ["127.0.0.0", 8, "ipv4"],
  ["::1", 128, "ipv6"],
]);
const PRIVATE = blocks([
  ["10.0.0.0", 8, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  // CGNAT, which tailnets such as Tailscale use.
  ["100.64.0.0", 10, "ipv4"],
  ["fc00::", 7, "ipv6"],
]);

export function classify(address: string): AddressClass {
  const family = isIP(address);
  if (family === 0) return "refused";
  const type = family === 4 ? "ipv4" : "ipv6";
  if (REFUSED.check(address, type)) return "refused";
  if (LOOPBACK.check(address, type)) return "loopback";
  return PRIVATE.check(address, type) ? "private" : "refused";
}

// Where requests go: the URL as typed, the address it was checked at, and how to name the host.
export type Target = {
  readonly url: string;
  readonly https: boolean;
  readonly hostname: string;
  readonly address: string;
  readonly port: number;
  readonly addressClass: Exclude<AddressClass, "refused">;
};

const refused = (detail: string) => new LocalModelError({ reason: "address_refused", detail });

// Only a scheme, a host and a port: no credentials, path, query or fragment, since a server's API
// paths are fixed and a key goes in its own field.
export function parseServerUrl(text: string): URL | LocalModelError {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refused(`${text} isn't an address.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return refused("A model server's address starts with http:// or https://.");
  if (url.username !== "" || url.password !== "") return refused("Put a server's key in the key field, not in its address.");
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || /[?#]/.test(text)) return refused("Give only the server's scheme, host and port: Runnerbox uses each server's own API paths.");
  return url;
}

export type Lookup = (hostname: string) => Promise<ReadonlyArray<{ readonly address: string; readonly family: number }>>;
export const systemLookup: Lookup = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

// Resolves the host once and checks every address it has: a name with any refused address is
// refused, so a rebinding answer can't pick the public one. Requests then connect to the checked
// address, never resolving again. `lan` is the owner's confirmation for their own network.
export async function resolveTarget(text: string, lan: boolean, lookup: Lookup = systemLookup): Promise<Target | LocalModelError> {
  const url = parseServerUrl(text);
  if (url instanceof LocalModelError) return url;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: ReadonlyArray<string>;
  if (isIP(hostname) !== 0) addresses = [hostname];
  else {
    try {
      addresses = (await lookup(hostname)).map((each) => each.address);
    } catch {
      return new LocalModelError({ reason: "unreachable", detail: `${hostname} doesn't resolve to an address from this machine.` });
    }
  }
  if (addresses.length === 0) return new LocalModelError({ reason: "unreachable", detail: `${hostname} doesn't resolve to an address from this machine.` });
  const classes = addresses.map(classify);
  const bad = addresses.find((_, index) => classes[index] === "refused");
  if (bad !== undefined) return refused(bad === hostname ? `Runnerbox doesn't send threads to ${bad}: only this machine and private, tailnet or .local addresses on your own network.` : `${hostname} resolves to ${bad}, which isn't this machine or your own network, so Runnerbox doesn't send threads there.`);
  // Loopback first, so `localhost` stays this machine's.
  const index = classes.includes("loopback") ? classes.indexOf("loopback") : 0;
  const addressClass = classes[index] === "loopback" ? "loopback" : "private";
  if (addressClass === "private" && !lan) return new LocalModelError({ reason: "needs_lan", detail: `${hostname} is on your network, not this machine. Confirm that a thread's evidence may cross your network to it.` });
  const https = url.protocol === "https:";
  return { url: url.origin, https, hostname, address: addresses[index]!, port: url.port === "" ? (https ? 443 : 80) : Number(url.port), addressClass };
}
