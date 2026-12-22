import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { test } from "node:test";
import type { SshRoute } from "@runnerbox/client-runtime";
import { createTunnels } from "./tunnels.ts";

// A stand-in for `ssh -N -L 127.0.0.1:<port>:...`: listens on that local port until it's killed.
const STAND_IN = `
const forward = process.argv[process.argv.indexOf("-L") + 1];
require("node:net").createServer((socket) => socket.end()).listen(Number(forward.split(":")[1]), "127.0.0.1");
`;

const route: SshRoute = { kind: "ssh", host: "example.invalid", sshPort: null, remotePort: 4517, serverCommand: "runnerbox" };

// Every stand-in started, and a way to wait for one to exit.
function standIns() {
  const started: ChildProcess[] = [];
  const run = (args: ReadonlyArray<string>) => {
    const child = spawn(process.execPath, ["-e", STAND_IN, "--", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    started.push(child);
    return child;
  };
  const exited = (child: ChildProcess) => new Promise<void>((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once("exit", () => resolve())));
  return { started, run, exited };
}

test("a forward is shared by opens that overlap, and closing it stops its ssh", async () => {
  const ssh = standIns();
  const tunnels = createTunnels(ssh.run);
  const [first, second] = await Promise.all([tunnels.open(route), tunnels.open(route)]);
  assert.equal(first.baseUrl, second.baseUrl);
  assert.equal(ssh.started.length, 1);
  tunnels.close(route);
  await ssh.exited(ssh.started[0]!);
});

test("a forward closed while it's still starting is stopped once it starts, and a later open starts afresh", async () => {
  const ssh = standIns();
  const tunnels = createTunnels(ssh.run);
  const opening = tunnels.open(route);
  tunnels.close(route);
  await assert.rejects(opening);
  assert.equal(ssh.started.length, 1);
  await ssh.exited(ssh.started[0]!);
  await tunnels.open(route);
  assert.equal(ssh.started.length, 2);
  tunnels.closeAll();
  await ssh.exited(ssh.started[1]!);
});
