import assert from "node:assert/strict";
import { test } from "node:test";
import type { SshRoute } from "@runnerbox/client-runtime";
import { sshTarget, targetFromConfig } from "./sshTarget.ts";

const route: SshRoute = { kind: "ssh", host: "user@alias", sshPort: 2222, remotePort: 4517, serverCommand: "runnerbox" };

test("the machine is where ssh's config sends the host, read with ssh -G and nothing connected", async () => {
  let args: ReadonlyArray<string> = [];
  const target = await sshTarget(route, async (given) => {
    args = given;
    return "user user\nhostname 192.0.2.7\nport 2222\nproxyusefdpass no\n";
  });
  assert.deepEqual(target, { host: "192.0.2.7", port: 2222 });
  assert.deepEqual([args[0], ...args.slice(-2)], ["-G", "--", "user@alias"]);
});

test("through a jump host or proxy command, or with no config read, there's nothing to wait for", async () => {
  assert.equal(targetFromConfig("hostname example.local\nport 22\nproxyjump example-jump\n"), null);
  assert.equal(targetFromConfig("hostname example.local\nport 22\nproxycommand nc %h %p\n"), null);
  assert.equal(targetFromConfig("port 22\n"), null);
  assert.equal(await sshTarget(route, async () => Promise.reject(new Error("exit 255"))), null);
  assert.equal(await sshTarget({ ...route, host: "-oProxyCommand=sh" }, async () => "hostname x\nport 22\n"), null);
});
