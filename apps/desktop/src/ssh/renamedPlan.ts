import { existsSync } from "node:fs";
import type { SshRefusalKind, SshRoute } from "@runnerbox/client-runtime";

// A machine on a network by cable and Wi-Fi can restart, see its own mDNS name as taken, and come
// up as `<name>-2.local`. This decides when another name may be tried as the same machine, and how:
// ssh still goes to the route's host, so the user's config for it applies, with its address
// swapped for the other name's and its host key checked against the key already trusted for the
// route's name. Anyone on the network can announce any name, so that key is the only proof.

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const LOCAL = new RegExp(`^${LABEL}\\.local$`);
// A name Avahi or mDNSResponder numbered, as `example-2.local`: its root and the number, from 2 up
// with no leading zero, as they number.
const NUMBERED = new RegExp(`^(${LABEL})-([2-9]|[1-9]\\d{1,3})\\.local$`);
// What ssh's config may set as a key's name and be handed back to ssh unchanged.
const ALIAS = /^[^\s%$"'\\]+$/;
// A file `ssh -G` printed, already expanded, that can be handed back unchanged: nothing ssh would
// expand again on the way back (`%` tokens, `${VAR}`).
const FILE = /^\/[^\s%$"'\\]*$/;
// Where ssh's config says the host keys are trusted and revoked, by `ssh -G`'s key and the option.
const KEY_FILES = [
  ["userknownhostsfile", "UserKnownHostsFile"],
  ["globalknownhostsfile", "GlobalKnownHostsFile"],
  ["revokedhostkeys", "RevokedHostKeys"],
] as const;

// The values `ssh -G` printed, by lowercased key. ssh prints each set option once.
export function readConfig(output: string) {
  return new Map(output.split(/\r?\n/).flatMap((line) => (line.includes(" ") ? [[line.slice(0, line.indexOf(" ")).toLowerCase(), line.slice(line.indexOf(" ") + 1).trim()] as const] : [])));
}

// The name known_hosts holds a key for at this port: ssh files a port other than 22 as
// `[name]:port`, and an alias must say so to match it.
export const keyName = (name: string, port: number) => (port === 22 ? name : `[${name}]:${port}`);

const nameOf = (host: string) => host.slice(host.lastIndexOf("@") + 1).toLowerCase();
const rootOf = (name: string) => NUMBERED.exec(name)?.[1] ?? name.slice(0, -".local".length);

// The route's name when it's an mDNS name, the only kind another name is ever tried for.
export const mdnsName = (route: SshRoute) => (LOCAL.test(nameOf(route.host)) ? nameOf(route.host) : null);

// What a try must pin to the route's own config, since ssh reads its config again for the name a
// try connects to, and a `Match host` or `Match exec` block for that name, which anyone on the
// network can choose, could trust other keys: the known_hosts files, the revocations and the port,
// and GSSAPI key exchange (a distribution's patch), which authenticates a host without its key.
// Null when they can't be handed back exactly: `ssh -G` joins several files with spaces, so a path
// holding a space can't be told from two, or when GSSAPI key exchange is on.
export function pinsFrom(config: ReadonlyMap<string, string>, exists: (path: string) => boolean): ReadonlyArray<string> | null {
  const port = Number(config.get("port"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const pins = ["-o", `Port=${port}`];
  for (const [key, option] of KEY_FILES) {
    const value = config.get(key) ?? (key === "revokedhostkeys" ? "none" : undefined);
    if (value === undefined) return null;
    const files = value.split(" ");
    if (value !== "none" && !files.every((file) => FILE.test(file))) return null;
    for (let from = 0; from < files.length; from++) for (let to = from + 1; to < files.length; to++) if (exists(files.slice(from, to + 1).join(" "))) return null;
    pins.push("-o", `${option}=${value}`);
  }
  const gssapi = config.get("gssapikeyexchange");
  if (gssapi === "yes") return null;
  if (gssapi !== undefined) pins.push("-o", "GSSAPIKeyExchange=no");
  return pins;
}

// How to try the route as a machine that changed its name, or null where it can't be: only a
// `.local` name ssh's config leaves alone (no HostName of its own, no jump host or proxy), so it was
// an mDNS name to begin with, and only with its key files pinned.
// - `renamed`: the name no longer resolves. Announced names are tried, each proving `alias`'s key.
// - `numbered`: a numbered name whose key isn't known. Its own address is tried, proving the key
//   known for `root`, its root's name, and the route may be saved as `rootHost` (`savesUnderRoot`).
export type RenamedPlan =
  | { readonly kind: "renamed"; readonly name: string; readonly alias: string; readonly pins: ReadonlyArray<string> }
  | { readonly kind: "numbered"; readonly alias: string; readonly pins: ReadonlyArray<string>; readonly root: string; readonly rootHost: string };

const leftAlone = (config: ReadonlyMap<string, string>, name: string) =>
  (config.get("hostname") ?? "").toLowerCase() === name && ["proxyjump", "proxycommand"].every((key) => (config.get(key) ?? "none") === "none");

export function planFor(route: SshRoute, failure: SshRefusalKind | undefined, configOutput: string, exists: (path: string) => boolean = existsSync): RenamedPlan | null {
  const name = mdnsName(route);
  if (name === null) return null;
  const config = readConfig(configOutput);
  if (!leftAlone(config, name)) return null;
  const pins = pinsFrom(config, exists);
  if (pins === null) return null;
  const port = Number(config.get("port"));
  const ownAlias = config.get("hostkeyalias");
  if (ownAlias !== undefined && !ALIAS.test(ownAlias)) return null;
  if (failure === "unresolved") return { kind: "renamed", name, alias: ownAlias ?? keyName(name, port), pins };
  // A key the config files under its own alias was already looked for under it, and not found.
  const numbered = NUMBERED.exec(name);
  if (failure === "unknown_host" && numbered !== null && ownAlias === undefined) {
    const root = `${numbered[1]}.local`;
    return { kind: "numbered", alias: keyName(root, port), pins, root, rootHost: `${route.host.slice(0, route.host.lastIndexOf("@") + 1)}${root}` };
  }
  return null;
}

// Whether a route that proved its root's key may be saved under the root's name: only when ssh's
// config for that name reaches it the same way, as the same user, at the same port, checking the
// same key files under the name itself. Otherwise the root's name would go somewhere else.
export function savesUnderRoot(typedOutput: string, rootOutput: string, root: string) {
  const typed = readConfig(typedOutput);
  const rooted = readConfig(rootOutput);
  return leftAlone(rooted, root) && !rooted.has("hostkeyalias") && ["user", "port", ...KEY_FILES.map(([key]) => key)].every((key) => rooted.get(key) === typed.get(key));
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
// The key must be the one on file for `alias` in the route's own key files (`pins`), whatever the
// config says for the name tried: strict checking forced; no proxy or jump host, which a config may
// let skip the check (NoHostAuthenticationForProxyCommand); no key learnt or written
// (UpdateHostKeys, CheckHostIP); no key vouched for from anywhere but the key files
// (KnownHostsCommand, VerifyHostKeyDNS); no check skipped for an address on this machine
// (NoHostAuthenticationForLocalhost); and no shared connection reused, which would skip the check
// (ControlMaster, ControlPath).
export const trialOptions = (hostName: string | null, plan: Pick<RenamedPlan, "alias" | "pins">) => [
  ...(hostName === null ? [] : ["-o", `HostName=${hostName}`]),
  "-o", `HostKeyAlias=${plan.alias}`,
  "-o", "StrictHostKeyChecking=yes",
  "-o", "ProxyCommand=none",
  "-o", "ProxyJump=none",
  "-o", "UpdateHostKeys=no",
  "-o", "CheckHostIP=no",
  "-o", "KnownHostsCommand=none",
  "-o", "VerifyHostKeyDNS=no",
  "-o", "NoHostAuthenticationForLocalhost=no",
  "-o", "ControlMaster=no",
  "-o", "ControlPath=none",
  "-o", "ConnectTimeout=4",
  ...plan.pins,
];
