import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readThermal } from "./host-thermal.ts";

const dir = await mkdtemp(join(tmpdir(), "runnerbox-thermal-"));
after(() => rm(dir, { recursive: true }));

// A sysfs with these files, each path relative to its root.
async function sys(name: string, files: Record<string, string>) {
  const root = join(dir, name);
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), `${contents}\n`);
  }
  return root;
}

test("the CPU and NVMe temperatures, the fastest fan and the average clock come from sysfs", async () => {
  const root = await sys("amd", {
    "class/hwmon/hwmon0/name": "acpitz",
    "class/hwmon/hwmon0/temp1_input": "99000",
    "class/hwmon/hwmon1/name": "k10temp",
    "class/hwmon/hwmon1/temp1_input": "77250",
    "class/hwmon/hwmon2/name": "nvme",
    "class/hwmon/hwmon2/temp1_input": "43850",
    "class/hwmon/hwmon3/name": "nct6798",
    "class/hwmon/hwmon3/fan1_input": "1200",
    "class/hwmon/hwmon3/fan2_input": "2350",
    "devices/system/cpu/cpu0/cpufreq/scaling_cur_freq": "4900000",
    "devices/system/cpu/cpu1/cpufreq/scaling_cur_freq": "3100000",
  });
  assert.deepEqual(await readThermal(root), { cpuTempC: 77, nvmeTempC: 44, fanRpm: 2350, cpuMHz: 4000 });
});

test("a machine that reports none of them gets none, rather than zeros", async () => {
  assert.deepEqual(await readThermal(await sys("bare", { "class/hwmon/hwmon0/name": "acpitz" })), {});
  assert.deepEqual(await readThermal(join(dir, "missing")), {});
});
