import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { readSshRefusal, type SshRoute } from "@runnerbox/client-runtime";
import { runConfig } from "../localNetwork/sshTarget.ts";
import { renamedSearch } from "./renamedSearch.ts";
import { createTunnels, type SpawnSsh } from "./tunnels.ts";

// The trust rule against the real OpenSSH client and a throwaway sshd on 127.0.0.1, with temp keys,
// a temp config and a temp known_hosts; the user's ~/.ssh is never read. No name is resolved: every
// HostName the app asks for is swapped for 127.0.0.1, and the one normal attempt that must fail
// as a name not found is answered by a stand-in. Skipped where there's no sshd to run.

const SSHD = ["/usr/sbin/sshd", "/usr/bin/sshd"].find((path) => existsSync(path));
const CODE = '{"code":"ABCDE-FGHJK-LMNPQ-RSTUV","environmentId":"env_example"}';
// Prints the code; the ` pair --json` the app adds is a comment to the shell there.
const SERVER_COMMAND = `printf '%s\\n' '${CODE}' #`;

let dir = "";
let port = 0;
// A second sshd, holding another key: a machine that announced a name it isn't.
let impostorPort = 0;
let sshd: ChildProcess | null = null;
let impostor: ChildProcess | null = null;
let skip: string | false = SSHD === undefined ? "no sshd here" : false;

const hostKey = (name: string) => readFileSync(join(dir, `${name}.pub`), "utf8").split(" ").slice(0, 2).join(" ");
const knownHosts = (lines: ReadonlyArray<string>) => writeFileSync(join(dir, "known_hosts"), lines.map((line) => `${line}\n`).join(""));
const baseConfig = () => `Host *\n  UserKnownHostsFile ${join(dir, "known_hosts")}\n  GlobalKnownHostsFile /dev/null\n  IdentityFile ${join(dir, "client")}\n  IdentitiesOnly yes\n  IdentityAgent none\n  User ${userInfo().username}\n  BatchMode yes\n`;

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), "rb-openssh-"));
  for (const name of ["host_a", "host_b", "client"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(dir, name)]);
  // A second key the sshd offers after login, which UpdateHostKeys would learn.
  execFileSync("ssh-keygen", ["-q", "-t", "rsa", "-b", "2048", "-N", "", "-f", join(dir, "host_rsa")]);
  writeFileSync(join(dir, "authorized_keys"), readFileSync(join(dir, "client.pub")));
  port = 20_000 + Math.floor(Math.random() * 20_000);
  const config = [`Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${join(dir, "host_a")}`, `HostKey ${join(dir, "host_rsa")}`, `AuthorizedKeysFile ${join(dir, "authorized_keys")}`, `PidFile ${join(dir, "sshd.pid")}`, "PasswordAuthentication no", "KbdInteractiveAuthentication no", "StrictModes no", "UsePAM no"];
  writeFileSync(join(dir, "sshd_config"), `${config.join("\n")}\n`);
  sshd = spawn(SSHD!, ["-f", join(dir, "sshd_config"), "-D", "-e"], { stdio: "ignore" });
  impostorPort = port + 1;
  const impostorConfig = config.map((line) => line.replace(`Port ${port}`, `Port ${impostorPort}`).replace(join(dir, "host_a"), join(dir, "host_b")).replace("sshd.pid", "impostor.pid")).filter((line) => !line.includes("host_rsa"));
  writeFileSync(join(dir, "impostor_config"), `${impostorConfig.join("\n")}\n`);
  impostor = spawn(SSHD!, ["-f", join(dir, "impostor_config"), "-D", "-e"], { stdio: "ignore" });
  // Pipes stdin and stdout to a port on loopback, as a ProxyCommand.
  writeFileSync(join(dir, "proxy.js"), 'const socket = require("node:net").connect(Number(process.argv[2]), "127.0.0.1"); process.stdin.pipe(socket); socket.pipe(process.stdout);\n');
  // Up when a connection with the right key works; anything else here is this machine, not the app.
  writeFileSync(join(dir, "config"), baseConfig());
  knownHosts([`[example.local]:${port} ${hostKey("host_a")}`]);
  // The impostor is up when it shows its key, which no known_hosts line trusts.
  const up = (sshPort: number, works: (probe: ReturnType<typeof spawnSync>) => boolean) => {
    const probe = spawnSync("ssh", ["-F", join(dir, "config"), "-p", String(sshPort), "-o", "HostName=127.0.0.1", "-o", `HostKeyAlias=[example.local]:${sshPort}`, "--", "example.local", "true"], { timeout: 5_000, encoding: "utf8" });
    return works(probe);
  };
  for (let tries = 0; tries < 25; tries++) {
    if (up(port, (probe) => probe.status === 0) && up(impostorPort, (probe) => String(probe.stderr).includes("Host key verification failed"))) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  skip = "the throwaway sshds took no connection";
});

after(() => {
  sshd?.kill();
  impostor?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// Real ssh with the temp config, reaching 127.0.0.1 for whatever HostName the app asked for. The
// normal attempt at a name that's gone answers as ssh does when it can't resolve one.
const everyChild: ChildProcess[] = [];
afterEach(() => {
  for (const child of everyChild.splice(0)) child.kill();
});

function realSsh(gone: string | null) {
  const asked: Array<string | null> = [];
  const run: SpawnSsh = (args, output) => {
    const child = spawnFor(args, output);
    everyChild.push(child);
    return child;
  };
  const spawnFor = (args: ReadonlyArray<string>, output: boolean) => {
    const hostName = args.find((value) => value.startsWith("HostName="))?.slice("HostName=".length) ?? null;
    asked.push(hostName);
    const stdio: ["ignore", "pipe" | "ignore", "pipe"] = ["ignore", output ? "pipe" : "ignore", "pipe"];
    if (hostName === null && args.at(args.indexOf("--") + 1) === gone) {
      return spawn(process.execPath, ["-e", `process.stderr.write("ssh: Could not resolve hostname ${gone}: Name or service not known\\n", () => process.exit(255))`], { stdio });
    }
    const swapped = args.map((value) => (value.startsWith("HostName=") ? "HostName=127.0.0.1" : value));
    return spawn("ssh", ["-F", join(dir, "config"), ...(hostName === null ? ["-o", "HostName=127.0.0.1"] : []), ...swapped], { stdio });
  };
  return { run, asked };
}

const route = (host: string): SshRoute => ({ kind: "ssh", host, sshPort: port, remotePort: 4517, serverCommand: SERVER_COMMAND });
const kindOf = (failure: unknown) => readSshRefusal(failure instanceof Error ? failure.message : "")?.kind;
const tunnelsFor = (ssh: ReturnType<typeof realSsh>) =>
  createTunnels(ssh.run, {}, renamedSearch({ look: async () => ["example-2.local"], config: (args, signal) => runConfig(["-F", join(dir, "config"), ...args], signal) }));

test("real OpenSSH: an announced name proving the key on file for [name]:port pairs, learning no key; a bare name, another key or none doesn't", async (t) => {
  if (skip) return t.skip(skip);
  writeFileSync(join(dir, "config"), `Host example.local\n  UpdateHostKeys yes\n${baseConfig()}`);
  knownHosts([`[example.local]:${port} ${hostKey("host_a")}`]);
  const ssh = realSsh("example.local");
  assert.deepEqual(await tunnelsFor(ssh).fetchPairingCode(route("example.local")), JSON.parse(CODE));
  // The normal try, the forward that proves the key, then the command under that name.
  assert.deepEqual(ssh.asked, [null, "example-2.local", "example-2.local"]);
  assert.equal(readFileSync(join(dir, "known_hosts"), "utf8"), `[example.local]:${port} ${hostKey("host_a")}\n`, "the sshd's other key isn't written");

  for (const [label, lines] of Object.entries({
    bare: [`example.local ${hostKey("host_a")}`],
    another: [`[example.local]:${port} ${hostKey("host_b")}`],
    none: [`[example-2.local]:${port} ${hostKey("host_a")}`],
  })) {
    knownHosts(lines);
    const failure = await tunnelsFor(realSsh("example.local")).fetchPairingCode(route("example.local")).then(
      () => assert.fail(`${label}: paired`),
      (error: unknown) => error,
    );
    assert.equal(kindOf(failure), "unresolved", label);
  }
});

test("real OpenSSH: a config that accepts new keys, vouches for any key, skips localhost or holds a live shared connection lets no candidate in, and known_hosts is never written", async (t) => {
  if (skip) return t.skip(skip);
  // Vouches for the sshd's real key under any name asked.
  writeFileSync(join(dir, "vouch.sh"), `#!/bin/sh\necho "$1 ${hostKey("host_a")}"\n`, { mode: 0o755 });
  const hostile = `Host example.local\n  StrictHostKeyChecking accept-new\n  UpdateHostKeys yes\n  CheckHostIP yes\n  NoHostAuthenticationForLocalhost yes\n  VerifyHostKeyDNS yes\n  KnownHostsCommand ${join(dir, "vouch.sh")} %H\n  ControlMaster auto\n  ControlPath ${join(dir, "cm-%p")}\n  ControlPersist 60\n`;
  writeFileSync(join(dir, "config"), hostile + baseConfig());
  knownHosts([]);
  // A live shared connection to that address, made the config's own way.
  const master = spawnSync("ssh", ["-F", join(dir, "config"), "-p", String(port), "-o", "HostName=127.0.0.1", "--", "example.local", "true"], { timeout: 10_000 });
  assert.equal(master.status, 0, String(master.stderr));
  try {
    assert.ok(existsSync(join(dir, `cm-${port}`)), "the shared connection is up");
    knownHosts([]);
    const failure = await tunnelsFor(realSsh("example.local")).fetchPairingCode(route("example.local")).then(
      () => assert.fail("a candidate got in"),
      (error: unknown) => error,
    );
    assert.equal(kindOf(failure), "unresolved");
    assert.equal(readFileSync(join(dir, "known_hosts"), "utf8"), "");
  } finally {
    spawnSync("ssh", ["-F", join(dir, "config"), "-p", String(port), "-o", "HostName=127.0.0.1", "-O", "exit", "example.local"], { timeout: 5_000 });
  }
});

test("real OpenSSH: a numbered name whose own key isn't known connects on proving its root's key, and is saved under the root", async (t) => {
  if (skip) return t.skip(skip);
  writeFileSync(join(dir, "config"), baseConfig());
  knownHosts([`[example.local]:${port} ${hostKey("host_a")}`]);
  const tunnels = tunnelsFor(realSsh(null));
  assert.deepEqual(await tunnels.fetchPairingCode(route("example-2.local")), JSON.parse(CODE));
  knownHosts([`[example.local]:${port} ${hostKey("host_b")}`]);
  assert.equal(kindOf(await tunnels.fetchPairingCode(route("example-2.local")).catch((error: unknown) => error)), "unknown_host");
  assert.equal(readFileSync(join(dir, "known_hosts"), "utf8"), `[example.local]:${port} ${hostKey("host_b")}\n`);
});

test("real OpenSSH: a Match block for the name tried can't bring in a proxy that skips the check, or key files that trust another key", async (t) => {
  if (skip) return t.skip(skip);
  // The name tried reaches this sshd, which holds key B, while key A is trusted for example.local.
  knownHosts([`[example.local]:${impostorPort} ${hostKey("host_a")}`]);
  writeFileSync(join(dir, "trusts_any"), `* ${hostKey("host_b")}\n`);
  // Each try swaps the name it's given for 127.0.0.1, so a block for that address is a block for
  // the announced name, which anyone on the network chooses.
  const proxy = `  ProxyCommand ${process.execPath} ${join(dir, "proxy.js")} %p\n  NoHostAuthenticationForProxyCommand yes\n`;
  for (const [label, block] of Object.entries({
    proxy: `Match host 127.0.0.1\n${proxy}`,
    exec: `Match exec "test %h = 127.0.0.1"\n${proxy}`,
    jump: `Match host 127.0.0.1\n  ProxyJump ${userInfo().username}@127.0.0.1:${impostorPort}\n  NoHostAuthenticationForProxyCommand yes\n`,
    knownHosts: `Match host 127.0.0.1\n  UserKnownHostsFile ${join(dir, "trusts_any")}\n`,
    globalKnownHosts: `Match host 127.0.0.1\n  GlobalKnownHostsFile ${join(dir, "trusts_any")}\n`,
  })) {
    writeFileSync(join(dir, "config"), block + baseConfig());
    const failure = await tunnelsFor(realSsh("example.local")).fetchPairingCode({ ...route("example.local"), sshPort: impostorPort }).then(
      () => assert.fail(`${label}: the impostor paired`),
      (error: unknown) => error,
    );
    assert.equal(kindOf(failure), "unresolved", label);
  }
});

test("real OpenSSH: a numbered name is saved under its root only where ssh's config for the root leads to the same place", async (t) => {
  if (skip) return t.skip(skip);
  knownHosts([`[example.local]:${port} ${hostKey("host_a")}`]);
  writeFileSync(join(dir, "config"), baseConfig());
  const same = tunnelsFor(realSsh(null));
  assert.equal((await same.open(route("example-2.local"))).host, "example.local");
  same.closeAll();
  writeFileSync(join(dir, "config"), `Host example.local\n  HostName other.example\n${baseConfig()}`);
  const elsewhere = tunnelsFor(realSsh(null));
  assert.deepEqual(Object.keys(await elsewhere.open(route("example-2.local"))), ["baseUrl"]);
  elsewhere.closeAll();
});

test("real OpenSSH: a key revoked for the route's name stays revoked, whatever a Match block for the name tried says", async (t) => {
  if (skip) return t.skip(skip);
  // Key A is trusted and revoked, as after it was stolen; the sshd holding it answers the name tried.
  knownHosts([`[example.local]:${port} ${hostKey("host_a")}`]);
  writeFileSync(join(dir, "revoked"), `${hostKey("host_a")}\n`);
  writeFileSync(join(dir, "config"), `Match host 127.0.0.1\n  RevokedHostKeys none\nHost *\n  RevokedHostKeys ${join(dir, "revoked")}\n${baseConfig()}`);
  const failure = await tunnelsFor(realSsh("example.local")).fetchPairingCode(route("example.local")).then(
    () => assert.fail("a revoked key paired"),
    (error: unknown) => error,
  );
  assert.equal(kindOf(failure), "unresolved");
});

test("real OpenSSH: a pairing command that takes 6 seconds pairs under the announced name, and the try that found it ran nothing there", async (t) => {
  if (skip) return t.skip(skip);
  writeFileSync(join(dir, "config"), baseConfig());
  knownHosts([`[example.local]:${port} ${hostKey("host_a")}`]);
  const ssh = realSsh("example.local");
  const slow = { ...route("example.local"), serverCommand: `sleep 6; ${SERVER_COMMAND}` };
  assert.deepEqual(await tunnelsFor(ssh).fetchPairingCode(slow), JSON.parse(CODE));
  assert.deepEqual(ssh.asked, [null, "example-2.local", "example-2.local"]);
});
