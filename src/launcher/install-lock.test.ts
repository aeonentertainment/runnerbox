import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { holdInstallLock } from "./install-lock.ts";

const dir = await mkdtemp(join(tmpdir(), "rb-lock-"));
after(() => rm(dir, { recursive: true, force: true }));

test("a second up for the same install is refused while the first runs, and starts once it's gone", async () => {
  const path = join(dir, "box", "up.lock");
  const first = await holdInstallLock(path);
  await assert.rejects(holdInstallLock(path), /another runnerbox up is already running for this install/);
  await new Promise<void>((resolve) => first.close(() => resolve()));
  const second = await holdInstallLock(path);
  second.close();
});

test("a lock left by an up that was killed is taken over", async () => {
  const path = join(dir, "stale.lock");
  // A real `up`'s socket stays on disk when it's killed, and nothing listens there after.
  const holder = spawn(process.execPath, ["-e", `require("node:net").createServer().listen(${JSON.stringify(path)}, () => console.log("held"))`]);
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  holder.kill("SIGKILL");
  await new Promise((resolve) => holder.once("exit", resolve));
  const lock = await holdInstallLock(path);
  lock.close();
});
