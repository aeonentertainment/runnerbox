import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { cpuByUnit } from "./cpu-by-unit.ts";

const root = await mkdtemp(join(tmpdir(), "runnerbox-cgroup-"));
after(() => rm(root, { recursive: true }));

// Sets each unit's CPU time in microseconds, as cgroup v2's cpu.stat says it.
async function cpu(units: Record<string, number>) {
  for (const [path, usec] of Object.entries(units)) {
    await mkdir(join(root, path), { recursive: true });
    await writeFile(join(root, path, "cpu.stat"), `usage_usec ${usec}\nuser_usec 0\n`);
  }
}

const app = "user.slice/user-1000.slice/user@1000.service/app.slice";

test("each VM, service and user service shows the cores it used between two readings, and the rest is everything else", async () => {
  await cpu({ "": 0, "machine.slice/machine-qemu\\x2d4\\x2drunnerbox.scope": 0, "system.slice/dbus.service": 0, [`${app}/runnerbox-serve.service`]: 0, [`${app}/app-t3code.slice/app-t3code\\x2dagents.slice`]: 0 });
  const users = await cpuByUnit({
    root,
    uid: 1000,
    intervalMs: 1000,
    // Between the readings: the VM used 4 cores, serve half of one, the agents a tenth, and 0.4 went elsewhere.
    wait: () => cpu({ "": 5_000_000, "machine.slice/machine-qemu\\x2d4\\x2drunnerbox.scope": 4_000_000, [`${app}/runnerbox-serve.service`]: 500_000, [`${app}/app-t3code.slice/app-t3code\\x2dagents.slice`]: 100_000 }),
  });
  assert.deepEqual(
    users.map(({ name, kind, cores }) => [name, kind, Number(cores.toFixed(2))]),
    [
      ["runnerbox", "vm", 4],
      ["runnerbox-serve", "user-service", 0.5],
      ["t3code-agents", "user-service", 0.1],
      ["dbus", "service", 0],
      ["everything else", "rest", 0.4],
    ],
  );
});
