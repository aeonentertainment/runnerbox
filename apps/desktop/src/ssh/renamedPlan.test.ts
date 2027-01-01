import assert from "node:assert/strict";
import { test } from "node:test";
import type { SshRoute } from "@runnerbox/client-runtime";
import { candidatesFor, planFor, trialOptions } from "./renamedPlan.ts";

const route = (host: string, sshPort: number | null = null): SshRoute => ({ kind: "ssh", host, sshPort, remotePort: 4517, serverCommand: "runnerbox" });
const config = (lines: string) => `user example\n${lines}`;

test("a .local name that stopped resolving is tried elsewhere against the key known for it, at the port ssh really uses", () => {
  assert.deepEqual(planFor(route("example.local"), "unresolved", config("hostname example.local\nport 22\n")), { kind: "renamed", name: "example.local", alias: "example.local" });
  // known_hosts holds a key for another port as `[name]:port`, which a bare alias doesn't match.
  assert.deepEqual(planFor(route("user@Example.local", 2222), "unresolved", config("hostname example.local\nport 2222\n")), { kind: "renamed", name: "example.local", alias: "[example.local]:2222" });
  // The port can come from the config alone.
  assert.equal(planFor(route("example.local"), "unresolved", config("hostname example.local\nport 2200\n"))?.alias, "[example.local]:2200");
});

test("the user's own HostKeyAlias is the key's name, as ssh would use it", () => {
  assert.equal(planFor(route("example.local", 2222), "unresolved", config("hostname example.local\nport 2222\nhostkeyalias example-key\n"))?.alias, "example-key");
  assert.equal(planFor(route("example.local"), "unresolved", config("hostname example.local\nport 22\nhostkeyalias has%token\n")), null);
});

test("a name that wasn't an mDNS name, or ssh's config sends elsewhere, tries nothing", () => {
  const plain = config("hostname example.local\nport 22\n");
  assert.equal(planFor(route("example"), "unresolved", config("hostname example\nport 22\n")), null);
  assert.equal(planFor(route("example.invalid"), "unresolved", config("hostname example.invalid\nport 22\n")), null);
  assert.equal(planFor(route("example.local"), "unresolved", config("hostname 192.0.2.7\nport 22\n")), null);
  assert.equal(planFor(route("example.local"), "unresolved", config("hostname example.local\nport 22\nproxyjump example-jump\n")), null);
  assert.equal(planFor(route("example.local"), "unresolved", config("hostname example.local\nport 22\nproxycommand nc %h %p\n")), null);
  assert.equal(planFor(route("example.local"), "unresolved", "port 22\n"), null);
  // Only a name that didn't resolve looks elsewhere.
  for (const kind of ["denied", "refused", "unreachable", "changed_key", "timed_out", "local_network", "other"] as const) assert.equal(planFor(route("example.local"), kind, plain), null, kind);
});

test("a numbered name whose key isn't known tries its own address against its root's key, and saves under the root's name", () => {
  assert.deepEqual(planFor(route("user@example-2.local", 2222), "unknown_host", config("hostname example-2.local\nport 2222\n")), {
    kind: "numbered",
    alias: "[example.local]:2222",
    host: "user@example.local",
  });
  // Not numbered, or already filed under an alias of the config's, or not this failure: nothing.
  assert.equal(planFor(route("example.local"), "unknown_host", config("hostname example.local\nport 22\n")), null);
  assert.equal(planFor(route("example-2.local"), "unknown_host", config("hostname example-2.local\nport 22\nhostkeyalias example\n")), null);
  assert.equal(planFor(route("example-2.local"), "changed_key", config("hostname example-2.local\nport 22\n")), null);
  assert.equal(planFor(route("example-2.local"), "unknown_host", config("hostname 192.0.2.7\nport 22\n")), null);
});

test("names of the same family come first, lowest number first, then the rest as announced, and the name itself is never one", () => {
  assert.deepEqual(candidatesFor("example.local", ["other.local", "example-3.local", "example.local", "example-2.local", "examples.local"]), [
    "example-2.local",
    "example-3.local",
    "other.local",
    "examples.local",
  ]);
  assert.deepEqual(candidatesFor("example-2.local", ["other.local", "example-3.local", "example.local"]), ["example.local", "example-3.local", "other.local"]);
});

test("a try checks the key strictly against the alias, and writes, skips or reuses nothing whatever the config says", () => {
  const options = trialOptions("example-2.local", "[example.local]:2222");
  const pairs = new Map(options.flatMap((value, index) => (options[index - 1] === "-o" ? [value.split("=") as [string, string]] : [])));
  assert.deepEqual(Object.fromEntries(pairs), {
    HostName: "example-2.local",
    HostKeyAlias: "[example.local]:2222",
    StrictHostKeyChecking: "yes",
    UpdateHostKeys: "no",
    CheckHostIP: "no",
    KnownHostsCommand: "none",
    VerifyHostKeyDNS: "no",
    NoHostAuthenticationForLocalhost: "no",
    ControlMaster: "no",
    ControlPath: "none",
    ConnectTimeout: "5",
  });
  assert.ok(!trialOptions(null, "example.local").some((value) => value.startsWith("HostName=")));
});
