import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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

test("a lock left by an up that died is taken over", async () => {
  const path = join(dir, "stale.lock");
  // Nothing listens on it, as after a crash.
  await writeFile(path, "");
  const lock = await holdInstallLock(path);
  lock.close();
});
