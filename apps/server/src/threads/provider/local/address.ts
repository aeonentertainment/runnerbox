import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { LocalModelError } from "@runnerbox/contracts";

// Which addresses a local model's server may be at. This machine's loopback is fine. A private,
// CGNAT or tailnet address, or a .local name, is the owner's network, which evidence may cross once
// they confirm it. Anything else is refused: public addresses, link-local and cloud metadata,
// multicast, and every IPv6 range but loopback and unique-local. Checked where each request is
// made, against the address it connects to, not only in the form.

export type AddressClass = "loopback" | "private" | "refused";
// Why an address is refused: it's on the internet, or it's one no model server is at (link-local,
// metadata, multicast), which a name may carry beside a usable one, as a Mac's `.local` names do.
type Kind = Exclude<AddressClass, "refused"> | "public" | "blocked";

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
  // AWS's and Google Cloud's IPv6 metadata services sit in unique-local space.
  ["fd00:ec2::254", 128, "ipv6"],
  ["fd20:ce::254", 128, "ipv6"],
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

function kindOf(address: string): Kind {
  const family = isIP(address);
  if (family === 0) return "blocked";
  const type = family === 4 ? "ipv4" : "ipv6";
  if (REFUSED.check(address, type)) return "blocked";
  if (LOOPBACK.check(address, type)) return "loopback";
  return PRIVATE.check(address, type) ? "private" : "public";
}

export function classify(address: string): AddressClass {
  const kind = kindOf(address);
  return kind === "public" || kind === "blocked" ? "refused" : kind;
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

// The scheme, host and port an address names, to tell whether two name the same server.
export const originOf = (text: string) => (URL.canParse(text) ? new URL(text).origin : text);

export type Lookup = (hostname: string) => Promise<ReadonlyArray<{ readonly address: string; readonly family: number }>>;
export const systemLookup: Lookup = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

// Resolves the host once and checks every address it has: a name with any public address is
// refused, so a rebinding answer can't pick it. Of the rest, an allowed one is picked, loopback
// first, and addresses no server is at (a Mac's link-local beside its LAN address) are passed
// over. Requests then connect to the checked address, never resolving again. `lan` is the owner's
// confirmation for their own network.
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
  const kinds = addresses.map(kindOf);
  const literal = addresses.length === 1 && addresses[0] === hostname;
  const publicAddress = addresses.find((_, index) => kinds[index] === "public");
  const usable = kinds.findIndex((kind) => kind === "loopback");
  // Loopback first, so `localhost` stays this machine's.
  const index = usable !== -1 ? usable : kinds.findIndex((kind) => kind === "private");
  if (publicAddress !== undefined || index === -1) {
    const bad = publicAddress ?? addresses[0]!;
    return refused(literal ? `Runnerbox doesn't send threads to ${bad}: only this machine and private, tailnet or .local addresses on your own network.` : `${hostname} resolves to ${bad}, which isn't this machine or your own network, so Runnerbox doesn't send threads there.`);
  }
  const addressClass = kinds[index] === "loopback" ? "loopback" : "private";
  if (addressClass === "private" && !lan) return new LocalModelError({ reason: "needs_lan", detail: `${hostname} is on your network, not this machine. Confirm that a thread's evidence may cross your network to it.` });
  const https = url.protocol === "https:";
  return { url: url.origin, https, hostname, address: addresses[index]!, port: url.port === "" ? (https ? 443 : 80) : Number(url.port), addressClass };
}
