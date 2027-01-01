import type { SshRefusalKind, SshRoute } from "@runnerbox/client-runtime";

// A machine on a network by cable and Wi-Fi can restart, see its own mDNS name as taken, and come
// up as `<name>-2.local`. This decides when another name may be tried as the same machine, and how:
// ssh still goes to the route's host, so the user's config for it applies, with its address
// swapped for the other name's and its host key checked against the key already trusted for the
// route's name. Anyone on the network can announce any name, so that key is the only proof.

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const LOCAL = new RegExp(`^${LABEL}\\.local$`);
// A name Avahi or mDNSResponder numbered, as `example-2.local`: its root and the number.
const NUMBERED = new RegExp(`^(${LABEL})-(\\d{1,4})\\.local$`);
// What ssh's config may set as a key's name and be handed back to ssh unchanged.
const ALIAS = /^[^\s%"']+$/;

// The values `ssh -G` printed, by lowercased key. ssh prints each set option once.
export function readConfig(output: string) {
  return new Map(output.split(/\r?\n/).flatMap((line) => (line.includes(" ") ? [[line.slice(0, line.indexOf(" ")).toLowerCase(), line.slice(line.indexOf(" ") + 1).trim()] as const] : [])));
}

// The name known_hosts holds a key for at this port: ssh writes a port other than 22 as
// `[name]:port`, and a bare alias doesn't match it.
export const keyName = (name: string, port: number) => (port === 22 ? name : `[${name}]:${port}`);

const nameOf = (host: string) => host.slice(host.lastIndexOf("@") + 1).toLowerCase();
const rootOf = (name: string) => NUMBERED.exec(name)?.[1] ?? name.slice(0, -".local".length);

// How to try the route as a machine that changed its name, or null where it can't be: only a
// `.local` name ssh's config leaves alone (no HostName of its own, no jump host or proxy), so it was
// an mDNS name to begin with.
// - `renamed`: the name no longer resolves. Announced names are tried, each proving `alias`'s key.
// - `numbered`: a numbered name whose key isn't known. Its own address is tried, proving the key
//   known for its root's name, and the route is then saved as `host`, under that name.
export type RenamedPlan = { readonly kind: "renamed"; readonly name: string; readonly alias: string } | { readonly kind: "numbered"; readonly alias: string; readonly host: string };

export function planFor(route: SshRoute, failure: SshRefusalKind | undefined, configOutput: string): RenamedPlan | null {
  const name = nameOf(route.host);
  if (!LOCAL.test(name)) return null;
  const config = readConfig(configOutput);
  if ((config.get("hostname") ?? "").toLowerCase() !== name) return null;
  if (["proxyjump", "proxycommand"].some((key) => (config.get(key) ?? "none") !== "none")) return null;
  const port = Number(config.get("port"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const ownAlias = config.get("hostkeyalias");
  if (ownAlias !== undefined && !ALIAS.test(ownAlias)) return null;
  if (failure === "unresolved") return { kind: "renamed", name, alias: ownAlias ?? keyName(name, port) };
  // A key the config files under its own alias was already looked for under it, and not found.
  const numbered = NUMBERED.exec(name);
  if (failure === "unknown_host" && numbered !== null && ownAlias === undefined) {
    const root = `${numbered[1]}.local`;
    return { kind: "numbered", alias: keyName(root, port), host: `${route.host.slice(0, route.host.lastIndexOf("@") + 1)}${root}` };
  }
  return null;
}

// The announced names to try for `name`, in order: its own family first, as `example.local`,
// `example-2.local`, `example-3.local`, then the rest. `name` itself isn't one.
export function candidatesFor(name: string, hosts: ReadonlyArray<string>) {
  const root = rootOf(name);
  const number = (host: string) => Number(NUMBERED.exec(host)?.[2] ?? 0);
  const others = hosts.filter((host) => host !== name && LOCAL.test(host));
  const family = others.filter((host) => rootOf(host) === root).sort((a, b) => number(a) - number(b));
  return [...family, ...others.filter((host) => rootOf(host) !== root)];
}

// The options for one try: `hostName` is where ssh connects, or null for the route's own address.
// The key must be the one on file for `alias`, whatever the user's config says: strict checking
// forced; no key learnt or written (UpdateHostKeys, CheckHostIP); no key vouched for from
// anywhere but the known_hosts files (KnownHostsCommand, VerifyHostKeyDNS); no check skipped for
// an address on this machine (NoHostAuthenticationForLocalhost); and no shared connection reused,
// which would skip the check (ControlMaster, ControlPath).
export const trialOptions = (hostName: string | null, alias: string) => [
  ...(hostName === null ? [] : ["-o", `HostName=${hostName}`]),
  "-o", `HostKeyAlias=${alias}`,
  "-o", "StrictHostKeyChecking=yes",
  "-o", "UpdateHostKeys=no",
  "-o", "CheckHostIP=no",
  "-o", "KnownHostsCommand=none",
  "-o", "VerifyHostKeyDNS=no",
  "-o", "NoHostAuthenticationForLocalhost=no",
  "-o", "ControlMaster=no",
  "-o", "ControlPath=none",
  "-o", "ConnectTimeout=5",
];
