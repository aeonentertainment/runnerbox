import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { afterEach, test } from "node:test";
import { readSshRefusal, type SshRoute } from "@runnerbox/client-runtime";
import type { Look } from "../network/shortLook.ts";
import { renamedSearch } from "./renamedSearch.ts";
import { createTunnels } from "./tunnels.ts";

// A stand-in network for ssh: which names resolve, the host key each machine holds, and the keys
// known_hosts trusts under each name. The stand-in ssh reads its own arguments as ssh would:
// HostName where to connect, HostKeyAlias the name to check the key under, with `[name]:port`
// for a port other than 22. A machine that proves the key forwards (`-L`) or prints a pairing code.
type Network = { readonly at: Record<string, string>; readonly known: Record<string, string>; readonly hangs?: boolean; readonly pairMs?: number; readonly pairFails?: boolean };

const STAND_IN = `
const argv = process.argv;
const net = JSON.parse(process.env.STAND_IN_NETWORK);
const option = (name) => { for (let i = 0; i < argv.length - 1; i++) if (argv[i] === "-o" && argv[i + 1].startsWith(name + "=")) return argv[i + 1].slice(name.length + 1); return null; };
const dest = argv[argv.indexOf("--") + 1];
const name = dest.slice(dest.lastIndexOf("@") + 1).toLowerCase();
const port = argv.includes("-p") ? Number(argv[argv.indexOf("-p") + 1]) : 22;
const hostName = option("HostName") ?? name;
const fail = (line) => process.stderr.write(line + "\\n", () => process.exit(255));
if (net.hangs) setInterval(() => {}, 1000);
else if (!(hostName in net.at)) fail("ssh: Could not resolve hostname " + hostName + ": nodename nor servname provided, or not known");
else {
  const alias = option("HostKeyAlias") ?? (port === 22 ? name : "[" + name + "]:" + port);
  if (net.known[alias] !== net.at[hostName]) fail("Host key verification failed.");
  else if (argv.includes("-L")) require("node:net").createServer((socket) => socket.end()).listen(Number(argv[argv.indexOf("-L") + 1].split(":")[1]), "127.0.0.1");
  else if (net.pairFails) process.stderr.write("Error: no state directory\\n", () => process.exit(1));
  else setTimeout(() => process.stdout.write('{"code":"ABCDE-FGHJK-LMNPQ-RSTUV","environmentId":"env_example"}\\n', () => process.exit(0)), net.pairMs ?? 0);
}`;

// Every stand-in started, stopped after each test, so one that fails leaves nothing running.
const everyChild: ChildProcess[] = [];
afterEach(() => {
  for (const child of everyChild.splice(0)) child.kill();
});

function standIn(network: Network) {
  const runs: Array<{ readonly args: ReadonlyArray<string>; readonly child: ChildProcess }> = [];
  const run = (args: ReadonlyArray<string>, output: boolean) => {
    const child = spawn(process.execPath, ["-e", STAND_IN, "--", ...args], { stdio: ["ignore", output ? "pipe" : "ignore", "pipe"], env: { ...process.env, STAND_IN_NETWORK: JSON.stringify(network) } });
    everyChild.push(child);
    runs.push({ args, child });
    return child;
  };
  return { run, runs };
}

// `ssh -G` as a config with nothing of its own for the host would print it, key files expanded.
const FILES = "userknownhostsfile /home/example/.ssh/known_hosts\nglobalknownhostsfile /etc/ssh/ssh_known_hosts\nrevokedhostkeys none\n";
const plainConfig = async (args: ReadonlyArray<string>) => {
  const dest = args.at(-1)!;
  const port = args.includes("-p") ? args[args.indexOf("-p") + 1] : "22";
  return `user example\nhostname ${dest.slice(dest.lastIndexOf("@") + 1).toLowerCase()}\nport ${port}\n${FILES}`;
};

function looking(hosts: ReadonlyArray<string>) {
  const looks: number[] = [];
  const look: Look = async () => {
    looks.push(Date.now());
    return hosts;
  };
  return { look, looks };
}

// Waits for `check`, failing after 10 seconds rather than waiting for ever.
const until = async (check: () => boolean) => {
  for (const at = Date.now(); !check(); await new Promise((resolve) => setTimeout(resolve, 20))) if (Date.now() - at > 10_000) assert.fail("waited 10 seconds");
};
const route = (host: string, sshPort: number | null = null): SshRoute => ({ kind: "ssh", host, sshPort, remotePort: 4517, serverCommand: "runnerbox" });
const exited = (child: ChildProcess) => new Promise<void>((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once("exit", () => resolve())));
const kindOf = async (attempt: Promise<unknown>) => {
  const failure = await attempt.then(
    () => assert.fail("ssh succeeded"),
    (error: unknown) => error,
  );
  return readSshRefusal(failure instanceof Error ? failure.message : "")?.kind;
};
const hostNames = (runs: ReadonlyArray<{ readonly args: ReadonlyArray<string> }>) => runs.map(({ args }) => args.find((value) => value.startsWith("HostName="))?.slice("HostName=".length) ?? null);

// The machine known as example.local came back as example-2.local; another announces example-3.local.
const renamed: Network = { at: { "example-2.local": "KEY-A", "example-3.local": "KEY-B" }, known: { "example.local": "KEY-A", "[example.local]:2222": "KEY-A", "example-3.local": "KEY-B" } };

test("a saved machine whose name stopped resolving is reached at the announced name that proves its key, and the route keeps its name", async () => {
  const ssh = standIn(renamed);
  const { look } = looking(["example-3.local", "example-2.local"]);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look, config: plainConfig }));
  const opened = await tunnels.open(route("example.local"));
  assert.deepEqual(Object.keys(opened), ["baseUrl"]);
  // The normal attempt first, exactly as ever, then the like-named candidate.
  assert.deepEqual(hostNames(ssh.runs), [null, "example-2.local"]);
  assert.ok(!ssh.runs[0]!.args.some((value) => value.startsWith("HostKeyAlias=")));
  assert.equal(ssh.runs[1]!.args.at(-1), "example.local", "ssh still goes to the route's host, so its config applies");
  tunnels.closeAll();
  await exited(ssh.runs[1]!.child);
});

test("a pairing code comes from the announced name that proves the key, and from no other", async () => {
  const ssh = standIn(renamed);
  const { look } = looking(["example-3.local", "example-2.local"]);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look, config: plainConfig }));
  assert.deepEqual(await tunnels.fetchPairingCode(route("example.local")), { code: "ABCDE-FGHJK-LMNPQ-RSTUV", environmentId: "env_example" });

  // A machine with another key proves nothing: the failure stays the name not found.
  const impostor = standIn({ at: { "example-2.local": "KEY-EVIL" }, known: { "example.local": "KEY-A" } });
  const other = createTunnels(impostor.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  assert.equal(await kindOf(other.fetchPairingCode(route("example.local"))), "unresolved");
  assert.equal(await kindOf(other.open(route("example.local"))), "unresolved");
  assert.deepEqual(hostNames(impostor.runs), [null, "example-2.local", null]);
});

test("a machine whose pairing command is slow still pairs under its new name: the search only proves the key, with nothing run there", async () => {
  const ssh = standIn({ ...renamed, pairMs: 6_000 });
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  assert.deepEqual(await tunnels.fetchPairingCode(route("example.local")), { code: "ABCDE-FGHJK-LMNPQ-RSTUV", environmentId: "env_example" });
  // The normal try, a forward that proves the key and runs nothing, then the command once under that name.
  assert.deepEqual(hostNames(ssh.runs), [null, "example-2.local", "example-2.local"]);
  assert.ok(ssh.runs[1]!.args.includes("-N") && !ssh.runs[1]!.args.some((value) => value.includes("pair --json")));
  assert.ok(ssh.runs[2]!.args.at(-1)!.endsWith("pair --json"));
});

test("a numbered name with a slow pairing command pairs too, once its root's key is proved", async () => {
  const ssh = standIn({ at: { "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" }, pairMs: 6_000 });
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking([]).look, config: plainConfig }));
  assert.deepEqual(await tunnels.fetchPairingCode(route("example-2.local")), { code: "ABCDE-FGHJK-LMNPQ-RSTUV", environmentId: "env_example" });
});

test("when the command fails under the name that proved the key, its own failure is told, and that name doesn't rest", async () => {
  const ssh = standIn({ ...renamed, pairFails: true });
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  for (let round = 0; round < 2; round++) {
    const failure = await tunnels.fetchPairingCode(route("example.local")).then(
      () => assert.fail("paired"),
      (error: unknown) => error,
    );
    assert.deepEqual(readSshRefusal(failure instanceof Error ? failure.message : ""), { kind: "remote", line: "Error: no state directory" });
  }
  // Each round: the normal try, the forward that proves the key, the command under that name.
  assert.deepEqual(hostNames(ssh.runs), [null, "example-2.local", "example-2.local", null, "example-2.local", "example-2.local"]);
});

test("a cancel while the command runs under the name that proved the key stops it at once", async () => {
  const ssh = standIn({ ...renamed, pairMs: 60_000 });
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  const cancel = new AbortController();
  const fetching = tunnels.fetchPairingCode(route("example.local"), cancel.signal);
  await until(() => ssh.runs.length >= 3);
  const at = Date.now();
  cancel.abort();
  await kindOf(fetching);
  await exited(ssh.runs[2]!.child);
  assert.ok(Date.now() - at < 2_000, `${Date.now() - at} ms`);
});

test("with a port other than 22 the key is checked under [name]:port, as known_hosts files it", async () => {
  const ssh = standIn(renamed);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  await tunnels.open(route("example.local", 2222));
  assert.ok(ssh.runs[1]!.args.includes("HostKeyAlias=[example.local]:2222"));
  tunnels.closeAll();

  // Only a bare name on file for that port: not the key for it, so nothing connects.
  const bare = standIn({ at: { "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" } });
  const strict = createTunnels(bare.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  assert.equal(await kindOf(strict.open(route("example.local", 2222))), "unresolved");
});

test("a config that allows any new key can't let a candidate in: each try forces strict checking before the config is read", async () => {
  const ssh = standIn({ at: { "example-2.local": "KEY-EVIL" }, known: { "example.local": "KEY-A" } });
  const acceptNew = async (args: ReadonlyArray<string>) => `${await plainConfig(args)}stricthostkeychecking accept-new\nupdatehostkeys true\ncontrolmaster auto\ncontrolpath ~/.ssh/cm-%C\n`;
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: acceptNew }));
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
  const trial = ssh.runs[1]!.args;
  // The key files are the ones ssh's config gives the route's own name, whatever it says for the name tried.
  const pinned = ["UserKnownHostsFile=/home/example/.ssh/known_hosts", "GlobalKnownHostsFile=/etc/ssh/ssh_known_hosts", "RevokedHostKeys=none", "Port=22"];
  for (const forced of ["StrictHostKeyChecking=yes", "ProxyCommand=none", "ProxyJump=none", "UpdateHostKeys=no", "ControlPath=none", "ControlMaster=no", "KnownHostsCommand=none", ...pinned]) {
    assert.ok(trial.indexOf(forced) !== -1 && trial.indexOf(forced) < trial.indexOf("--"), forced);
  }
});

test("a config with its own HostName or a jump host, or a failure other than a name not found, tries no other name", async () => {
  const own = (lines: string) => async () => `user example\n${lines}${FILES}`;
  for (const [label, config] of Object.entries({ hostName: own("hostname 192.0.2.7\nport 22\n"), jump: own("hostname example.local\nport 22\nproxyjump example-jump\n"), proxy: own("hostname example.local\nport 22\nproxycommand nc %h %p\n") })) {
    const ssh = standIn({ at: { "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" } });
    const { look, looks } = looking(["example-2.local"]);
    const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look, config }));
    assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
    assert.equal(ssh.runs.length, 1, label);
    assert.equal(looks.length, 0, label);
  }
  // example.local answers with a key that isn't known: a changed or unknown key is never looked past.
  const ssh = standIn({ at: { "example.local": "KEY-EVIL", "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" } });
  let configs = 0;
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: async (args) => (configs++, plainConfig(args)) }));
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unknown_host");
  assert.equal(await kindOf(tunnels.fetchPairingCode(route("example.local"))), "unknown_host");
  assert.equal(ssh.runs.length, 2);
  assert.equal(configs, 2, "ssh -G is read, and the plan refuses");
  // Any other failure doesn't even read the config.
  const refused = standIn({ at: {}, known: {} });
  const refusing = (args: ReadonlyArray<string>, output: boolean) => (args.includes("-G") ? refused.run(args, output) : spawn(process.execPath, ["-e", 'process.stderr.write("ssh: connect to host example.local port 22: Connection refused\\n", () => process.exit(255))'], { stdio: ["ignore", output ? "pipe" : "ignore", "pipe"] }));
  configs = 0;
  const other = createTunnels(refusing, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: async (args) => (configs++, plainConfig(args)) }));
  assert.equal(await kindOf(other.open(route("example.local"))), "refused");
  assert.equal(await kindOf(other.fetchPairingCode(route("example.local"))), "refused");
  assert.equal(configs, 0);
  // Nor does a name that isn't `.local` failing as not found.
  const plain = createTunnels(standIn({ at: {}, known: {} }).run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: async (args) => (configs++, plainConfig(args)) }));
  assert.equal(await kindOf(plain.open(route("example.invalid"))), "unresolved");
  assert.equal(configs, 0);
});

test("a flood of announcements is tried a few at a time, and names that showed another key rest", async () => {
  const flood = Array.from({ length: 20 }, (_, index) => `example-${index + 2}.local`);
  const ssh = standIn({ at: Object.fromEntries(flood.map((host) => [host, "KEY-EVIL"])), known: { "example.local": "KEY-A" } });
  const { look } = looking(flood);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look, config: plainConfig }));
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
  assert.deepEqual(hostNames(ssh.runs), [null, "example-2.local", "example-3.local", "example-4.local", "example-5.local"]);
  // The next reconnect skips the four that refused and tries the next four.
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
  assert.deepEqual(hostNames(ssh.runs).slice(5), [null, "example-6.local", "example-7.local", "example-8.local", "example-9.local"]);
});

test("names that are gone or out of reach rest too, so dead names don't take every try on each reconnect", async () => {
  // Announced, but none of them answers.
  const dead = Array.from({ length: 8 }, (_, index) => `example-${index + 2}.local`);
  const ssh = standIn({ at: {}, known: { "example.local": "KEY-A" } });
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(dead).look, config: plainConfig }));
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
  assert.deepEqual(hostNames(ssh.runs).filter((host) => host !== null), dead);
});

test("the name that last proved the key is tried on every search, even after one answer with another key", async () => {
  const network = { at: { "example-2.local": "KEY-A" } as Record<string, string>, known: { "example.local": "KEY-A" } };
  const ssh = standIn(network);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  await tunnels.open(route("example.local"));
  tunnels.close(route("example.local"));
  network.at["example-2.local"] = "KEY-EVIL";
  assert.equal(await kindOf(tunnels.open(route("example.local"))), "unresolved");
  network.at["example-2.local"] = "KEY-A";
  await tunnels.open(route("example.local"));
  assert.deepEqual(hostNames(ssh.runs), [null, "example-2.local", null, "example-2.local", null, "example-2.local"]);
  tunnels.closeAll();
});

test("the name that proved the key is tried first on the next open, before any browse", async () => {
  const ssh = standIn(renamed);
  const { look, looks } = looking(["example-3.local", "example-2.local"]);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look, config: plainConfig }));
  await tunnels.open(route("example.local"));
  tunnels.close(route("example.local"));
  await tunnels.open(route("example.local"));
  assert.equal(looks.length, 1);
  assert.deepEqual(hostNames(ssh.runs), [null, "example-2.local", null, "example-2.local"]);
  tunnels.closeAll();
});

test("two opens of one route share one search, and closing it mid-search stops every ssh and the browse", async () => {
  const ssh = standIn({ at: { "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" } });
  let configs = 0;
  let browsing = 0;
  let stopped = 0;
  // A browse that finds the candidate, then hangs its try, until the look is stopped.
  const look: Look = (signal) => {
    browsing++;
    signal.addEventListener("abort", () => stopped++);
    return Promise.resolve(["example-2.local"]);
  };
  const hanging = standIn({ at: {}, known: {}, hangs: true });
  const run = (args: ReadonlyArray<string>, output: boolean) => (args.some((value) => value.startsWith("HostName=")) ? hanging.run(args, output) : ssh.run(args, output));
  const tunnels = createTunnels(run, {}, renamedSearch({ look, config: async (args) => (configs++, plainConfig(args)) }));
  const first = tunnels.open(route("example.local"));
  const second = tunnels.open(route("example.local"));
  await until(() => hanging.runs.length > 0);
  tunnels.close(route("example.local"));
  assert.equal(await kindOf(first), "unresolved");
  assert.equal(await kindOf(second), "unresolved");
  await exited(hanging.runs[0]!.child);
  assert.deepEqual([configs, browsing, stopped, hanging.runs.length], [1, 1, 1, 1]);
});

test("a window that goes mid-search stops it once no other window waits, and its code fetch too", async () => {
  const hanging = standIn({ at: {}, known: {}, hangs: true });
  const ssh = standIn({ at: {}, known: {} });
  const run = (args: ReadonlyArray<string>, output: boolean) => (args.some((value) => value.startsWith("HostName=")) ? hanging.run(args, output) : ssh.run(args, output));
  const tunnels = createTunnels(run, {}, renamedSearch({ look: looking(["example-2.local"]).look, config: plainConfig }));
  const window = new AbortController();
  const opening = tunnels.open(route("example.local"), window.signal);
  const fetching = tunnels.fetchPairingCode(route("example.local"), window.signal);
  await until(() => hanging.runs.length >= 2);
  const left = Date.now();
  window.abort();
  await Promise.all([kindOf(opening), kindOf(fetching)]);
  await Promise.all(hanging.runs.map(({ child }) => exited(child)));
  // At once, not when a try's own timeout ends it.
  assert.ok(Date.now() - left < 2_000, `${Date.now() - left} ms`);
});

test("a numbered name whose key isn't known connects on proving its root's key, and the forward is the one its root's name reuses", async () => {
  const ssh = standIn({ at: { "example-2.local": "KEY-A" }, known: { "[example.local]:2222": "KEY-A" } });
  const { look, looks } = looking([]);
  const tunnels = createTunnels(ssh.run, {}, renamedSearch({ look, config: plainConfig }));
  const opened = await tunnels.open(route("user@example-2.local", 2222));
  assert.equal(opened.host, "user@example.local");
  assert.deepEqual(hostNames(ssh.runs), [null, null]);
  assert.ok(ssh.runs[1]!.args.includes("HostKeyAlias=[example.local]:2222"));
  assert.equal(looks.length, 0, "the same address, so nothing is browsed");
  assert.equal((await tunnels.open(route("user@example.local", 2222))).baseUrl, opened.baseUrl);
  assert.equal(ssh.runs.length, 2);
  // Closing it under the numbered name, as a pairing does, leaves it for the root's name.
  tunnels.close(route("user@example-2.local", 2222));
  assert.equal((await tunnels.open(route("user@example.local", 2222))).baseUrl, opened.baseUrl);
  assert.equal(ssh.runs.length, 2);
  tunnels.close(route("user@example.local", 2222));
  await exited(ssh.runs[1]!.child);

  // With the root's name already on a forward of its own, the numbered name's is its own too, and
  // closing it ends it while the root's stays.
  const both = standIn({ at: { "example.local": "KEY-A", "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" } });
  const separate = createTunnels(both.run, {}, renamedSearch({ look, config: plainConfig }));
  const own = await separate.open(route("example.local"));
  const second = await separate.open(route("example-2.local"));
  assert.notEqual(second.baseUrl, own.baseUrl);
  separate.close(route("example-2.local"));
  await exited(both.runs[2]!.child);
  assert.equal(both.runs[0]!.child.exitCode, null, "the root's own forward stays");
  assert.equal((await separate.open(route("example.local"))).baseUrl, own.baseUrl);
  separate.closeAll();

  // Where ssh's config sends the root's name elsewhere, it still connects, under the name typed.
  const elsewhere = standIn({ at: { "example-2.local": "KEY-A" }, known: { "example.local": "KEY-A" } });
  const rootElsewhere = async (args: ReadonlyArray<string>) => (args.at(-1) === "example.local" ? `user example\nhostname other.example\nport 22\n${FILES}` : plainConfig(args));
  const kept = createTunnels(elsewhere.run, {}, renamedSearch({ look, config: rootElsewhere }));
  assert.deepEqual(Object.keys(await kept.open(route("example-2.local"))), ["baseUrl"]);
  kept.closeAll();

  // One that proves another key keeps today's failure.
  const impostor = standIn({ at: { "example-2.local": "KEY-EVIL" }, known: { "example.local": "KEY-A" } });
  const refused = createTunnels(impostor.run, {}, renamedSearch({ look, config: plainConfig }));
  assert.equal(await kindOf(refused.open(route("example-2.local"))), "unknown_host");
  assert.equal(await kindOf(refused.fetchPairingCode(route("example-2.local"))), "unknown_host");
});
