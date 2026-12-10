import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

test("serve under a service manager prints and stores no pairing code, so none lands in its log", async () => {
  const home = await mkdtemp(join(tmpdir(), "runnerbox-startup-"));
  // Piped stdout, as under systemd: not a terminal.
  const child = spawn(process.execPath, [new URL("../../../src/cli.ts", import.meta.url).pathname, "serve", "--port", String(await freePort())], {
    env: { ...process.env, XDG_STATE_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let output = "";
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        // Whichever comes last: the pointer to `pair`, or a code.
        if (/runnerbox pair|Pairing code:/.test(output)) resolve();
      });
      child.once("exit", () => reject(new Error(`serve exited early:\n${output}`)));
    });
    assert.doesNotMatch(output, /Pairing code:/);
    const auth = await readFile(join(home, "runnerbox", ".server", "auth.json"), "utf8").catch(() => "");
    assert.ok(!auth.includes("codeHash"), "no code was minted");
  } finally {
    // serve's first alert check writes .server/alerts.json just after it says where to pair, so
    // removing its home before it has exited can meet that write and fail with ENOTEMPTY.
    const exited = child.exitCode === null && child.signalCode === null ? once(child, "exit") : null;
    child.kill();
    await exited;
    await rm(home, { recursive: true, force: true });
  }
});
