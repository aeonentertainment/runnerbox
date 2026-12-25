import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES, readPairingLink } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";

const MAIN = fileURLToPath(new URL("../../../../src/main.ts", import.meta.url));
// Short, because `serve` listens on a socket under the state directory: macOS caps a socket path at
// 103 bytes, and its temp directory uses 49 of them.
const dir = await mkdtemp(join(tmpdir(), "rbx-"));
after(() => rm(dir, { recursive: true, force: true }));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

// `runnerbox open` in a directory that isn't a clone, with a scratch home, a tiny app, and a
// stand-in browser that writes down the URL it's given.
async function open(port: number, name: string) {
  const home = dir;
  const app = join(dir, "app");
  await mkdir(app, { recursive: true });
  await writeFile(join(app, "index.html"), "<!doctype html><title>runnerbox</title>");
  const opened = join(dir, `${name}.url`);
  const browser = join(dir, `${name}-browser.sh`);
  await writeFile(browser, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`);
  await chmod(browser, 0o755);
  let output = "";
  const child = spawn(process.execPath, [MAIN, "open", "--port", String(port)], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: join(home, "config"), BROWSER: browser, RUNNERBOX_WEB_DIST: app },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => (output += chunk));
  child.stderr?.on("data", (chunk) => (output += chunk));
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return { child, exited, output: () => output, url: async () => {
    // Loading the server from source takes a while on a busy machine.
    const deadline = Date.now() + 150_000;
    for (;;) {
      const url = await readFile(opened, "utf8").catch(() => "");
      if (url !== "") return url;
      if (Date.now() > deadline) throw new Error(`no browser was opened:\n${output}`);
      await sleep(100);
    }
  } };
}

const stop = async ({ child, exited }: { child: ChildProcess; exited: Promise<number | null> }) => {
  child.kill("SIGINT");
  return exited;
};

test("open starts serve on loopback, opens a link that pairs once with a person's scopes, reuses a running serve, and Ctrl-C stops what it started", async () => {
  const port = await freePort();
  const first = await open(port, "first");
  try {
    const url = await first.url();
    const link = readPairingLink(url, "/");
    assert.equal(link?.address, `http://127.0.0.1:${port}`);
    assert.ok(url.startsWith(`http://127.0.0.1:${port}/pair#`));
    assert.match(first.output(), /Started runnerbox at/);
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    const paired = await Effect.runPromise(pairWithCode(`http://127.0.0.1:${port}`, link?.code ?? "", "test"));
    assert.deepEqual([...paired.scopes].toSorted(), [...ALL_SCOPES].toSorted());
    await assert.rejects(Effect.runPromise(pairWithCode(`http://127.0.0.1:${port}`, link?.code ?? "", "test")), "the code works once");
    const pairedAt = Date.now();
    while (!first.output().includes("Paired in your browser.") && Date.now() - pairedAt < 10_000) await sleep(100);
    assert.match(first.output(), /Opened it in your browser\.$/m);
    assert.match(first.output(), /Paired in your browser\./, "said once the code was used, not before");

    // A second open uses the server the first started, and leaves it running.
    const second = await open(port, "second");
    assert.equal(readPairingLink(await second.url(), "/")?.address, `http://127.0.0.1:${port}`);
    assert.equal(await second.exited, 0);
    assert.match(second.output(), /Using the runnerbox server at/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  } finally {
    await stop(first);
  }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), "the server it started is gone");
});
