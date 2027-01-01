import assert from "node:assert/strict";
import { test } from "node:test";
import type { SshRoute } from "@runnerbox/client-runtime";
import { candidatesFor, pinsFrom, planFor, readConfig, savesUnderRoot, trialOptions } from "./renamedPlan.ts";

const route = (host: string, sshPort: number | null = null): SshRoute => ({ kind: "ssh", host, sshPort, remotePort: 4517, serverCommand: "runnerbox" });
// As `ssh -G` prints a config with nothing of its own for the host: key files expanded.
const FILES = "userknownhostsfile /home/example/.ssh/known_hosts /home/example/.ssh/known_hosts2\nglobalknownhostsfile /etc/ssh/ssh_known_hosts\nrevokedhostkeys none\n";
const config = (lines: string) => `user example\n${lines}${FILES}`;
const nothingThere = () => false;
const plan = (host: string, kind: Parameters<typeof planFor>[1], lines: string, sshPort: number | null = null) => planFor(route(host, sshPort), kind, config(lines), nothingThere);
const PINS = ["-o", "UserKnownHostsFile=/home/example/.ssh/known_hosts /home/example/.ssh/known_hosts2", "-o", "GlobalKnownHostsFile=/etc/ssh/ssh_known_hosts", "-o", "RevokedHostKeys=none"];

test("a .local name that stopped resolving is tried elsewhere against the key known for it, at the port ssh really uses", () => {
  assert.deepEqual(plan("example.local", "unresolved", "hostname example.local\nport 22\n"), { kind: "renamed", name: "example.local", alias: "example.local", pins: ["-o", "Port=22", ...PINS] });
  // known_hosts files a key for another port as `[name]:port`, and the alias must say so to match it.
  assert.equal(plan("user@Example.local", "unresolved", "hostname example.local\nport 2222\n", 2222)?.alias, "[example.local]:2222");
  // The port can come from the config alone.
  assert.equal(plan("example.local", "unresolved", "hostname example.local\nport 2200\n")?.alias, "[example.local]:2200");
});

test("the user's own HostKeyAlias is the key's name, as ssh would use it", () => {
  assert.equal(plan("example.local", "unresolved", "hostname example.local\nport 2222\nhostkeyalias example-key\n", 2222)?.alias, "example-key");
  assert.equal(plan("example.local", "unresolved", "hostname example.local\nport 22\nhostkeyalias has%token\n"), null);
});

test("a name that wasn't an mDNS name, or ssh's config sends elsewhere, tries nothing", () => {
  assert.equal(plan("example", "unresolved", "hostname example\nport 22\n"), null);
  assert.equal(plan("example.invalid", "unresolved", "hostname example.invalid\nport 22\n"), null);
  assert.equal(plan("example.local", "unresolved", "hostname 192.0.2.7\nport 22\n"), null);
  assert.equal(plan("example.local", "unresolved", "hostname example.local\nport 22\nproxyjump example-jump\n"), null);
  assert.equal(plan("example.local", "unresolved", "hostname example.local\nport 22\nproxycommand nc %h %p\n"), null);
  assert.equal(planFor(route("example.local"), "unresolved", "port 22\n", nothingThere), null);
  // Only a name that didn't resolve looks elsewhere.
  for (const kind of ["denied", "refused", "unreachable", "changed_key", "timed_out", "local_network", "other"] as const) assert.equal(plan("example.local", kind, "hostname example.local\nport 22\n"), null, kind);
});

test("the key files, revocations and port a try pins are ssh's own for the route's name, or nothing is tried", () => {
  const pins = (lines: string, exists: (path: string) => boolean = nothingThere) => pinsFrom(readConfig(`port 22\n${lines}`), exists);
  assert.deepEqual(pins(FILES), ["-o", "Port=22", ...PINS]);
  assert.deepEqual(pins("userknownhostsfile none\nglobalknownhostsfile none\nrevokedhostkeys /home/example/.ssh/revoked\n"), [
    "-o", "Port=22",
    "-o", "UserKnownHostsFile=none",
    "-o", "GlobalKnownHostsFile=none",
    "-o", "RevokedHostKeys=/home/example/.ssh/revoked",
  ]);
  // No revocations printed at all is none.
  assert.deepEqual(pins("userknownhostsfile /k\nglobalknownhostsfile /g\n")?.slice(-1), ["RevokedHostKeys=none"]);
  // A path holding a space prints as two; where the joined path is a file, it can't be told apart.
  assert.equal(pins("userknownhostsfile /home/example/my /keys\nglobalknownhostsfile /g\n", (path) => path === "/home/example/my /keys"), null);
  // Not absolute (a space split it), a token or variable ssh would expand again, quotes, or a file missing: nothing.
  for (const files of ["/home/example/my keys", "/home/example/%h", "/home/example/${HOME}", "~/.ssh/known_hosts", '"/k"']) assert.equal(pins(`userknownhostsfile ${files}\nglobalknownhostsfile /g\n`), null, files);
  assert.equal(pins("globalknownhostsfile /g\n"), null);
  assert.equal(pinsFrom(readConfig(FILES), nothingThere), null, "no port");
});

test("GSSAPI key exchange, which proves a host without its key, is forced off where ssh has it, and on means nothing is tried", () => {
  assert.deepEqual(pinsFrom(readConfig(`port 22\n${FILES}gssapikeyexchange no\n`), nothingThere)?.slice(-2), ["-o", "GSSAPIKeyExchange=no"]);
  assert.equal(pinsFrom(readConfig(`port 22\n${FILES}gssapikeyexchange yes\n`), nothingThere), null);
  assert.ok(!pinsFrom(readConfig(`port 22\n${FILES}`), nothingThere)?.includes("GSSAPIKeyExchange=no"), "an ssh without it would refuse the option");
});

test("a numbered name whose key isn't known tries its own address against its root's key", () => {
  assert.deepEqual(plan("user@example-2.local", "unknown_host", "hostname example-2.local\nport 2222\n", 2222), {
    kind: "numbered",
    alias: "[example.local]:2222",
    pins: ["-o", "Port=2222", ...PINS],
    root: "example.local",
    rootHost: "user@example.local",
  });
  // Not numbered as Avahi or mDNSResponder number, already filed under an alias of the config's, or
  // not this failure: nothing.
  for (const host of ["example.local", "example-1.local", "example-02.local"]) assert.equal(plan(host, "unknown_host", `hostname ${host}\nport 22\n`), null, host);
  assert.equal(plan("example-2.local", "unknown_host", "hostname example-2.local\nport 22\nhostkeyalias example\n"), null);
  assert.equal(plan("example-2.local", "changed_key", "hostname example-2.local\nport 22\n"), null);
  assert.equal(plan("example-2.local", "unknown_host", "hostname 192.0.2.7\nport 22\n"), null);
});

test("a route is saved under its root's name only where ssh's config for that name leads to the same place", () => {
  const typed = config("hostname example-2.local\nport 22\n");
  assert.equal(savesUnderRoot(typed, config("hostname example.local\nport 22\n"), "example.local"), true);
  for (const [label, root] of Object.entries({
    elsewhere: config("hostname other.example\nport 22\n"),
    port: config("hostname example.local\nport 2222\n"),
    user: config("hostname example.local\nport 22\n").replace("user example", "user someone"),
    jump: config("hostname example.local\nport 22\nproxyjump example-jump\n"),
    alias: config("hostname example.local\nport 22\nhostkeyalias example-key\n"),
    files: config("hostname example.local\nport 22\n").replace("/etc/ssh/ssh_known_hosts", "/etc/ssh/other_known_hosts"),
  })) {
    assert.equal(savesUnderRoot(typed, root, "example.local"), false, label);
  }
});

test("names of the same family come first, numbered from 2 with no leading zero, then the rest as announced, and the name itself is never one", () => {
  assert.deepEqual(candidatesFor("example.local", ["other.local", "example-3.local", "example.local", "example-2.local", "examples.local", "example-1.local", "example-02.local"]), [
    "example-2.local",
    "example-3.local",
    "other.local",
    "examples.local",
    "example-1.local",
    "example-02.local",
  ]);
  assert.deepEqual(candidatesFor("example-2.local", ["other.local", "example-3.local", "example.local"]), ["example.local", "example-3.local", "other.local"]);
});

test("a try checks the key strictly against the alias in the route's own key files, through no proxy, and writes, skips or reuses nothing", () => {
  const options = trialOptions("example-2.local", { alias: "[example.local]:2222", pins: ["-o", "Port=2222", ...PINS] });
  const pairs = new Map(options.flatMap((value, index) => (options[index - 1] === "-o" ? [[value.slice(0, value.indexOf("=")), value.slice(value.indexOf("=") + 1)] as const] : [])));
  assert.deepEqual(Object.fromEntries(pairs), {
    HostName: "example-2.local",
    HostKeyAlias: "[example.local]:2222",
    StrictHostKeyChecking: "yes",
    ProxyCommand: "none",
    ProxyJump: "none",
    UpdateHostKeys: "no",
    CheckHostIP: "no",
    KnownHostsCommand: "none",
    VerifyHostKeyDNS: "no",
    NoHostAuthenticationForLocalhost: "no",
    ControlMaster: "no",
    ControlPath: "none",
    ConnectTimeout: "4",
    Port: "2222",
    UserKnownHostsFile: "/home/example/.ssh/known_hosts /home/example/.ssh/known_hosts2",
    GlobalKnownHostsFile: "/etc/ssh/ssh_known_hosts",
    RevokedHostKeys: "none",
  });
  assert.ok(!trialOptions(null, { alias: "example.local", pins: [] }).some((value) => value.startsWith("HostName=")));
});
