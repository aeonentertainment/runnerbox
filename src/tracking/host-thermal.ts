import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// How hot the host runs and how hard it clocks, from sysfs, which needs no root. Each reading is
// absent when the machine doesn't report it: many boards, for one, don't expose their fans.
export type Thermal = { cpuTempC?: number; nvmeTempC?: number; fanRpm?: number; cpuMHz?: number };

// The CPU's own sensor, by driver: AMD's k10temp or zenpower, Intel's coretemp.
const CPU_SENSORS = new Set(["k10temp", "zenpower", "coretemp"]);

const read = (path: string) => readFile(path, "utf8").then((text) => text.trim(), () => null);
const number = (text: string | null) => (text === null || text === "" || Number.isNaN(Number(text)) ? undefined : Number(text));

export async function readThermal(sys = "/sys"): Promise<Thermal> {
  const thermal: Thermal = {};
  const hwmonDir = join(sys, "class", "hwmon");
  for (const entry of await readdir(hwmonDir).catch(() => [])) {
    const dir = join(hwmonDir, entry);
    const name = await read(join(dir, "name"));
    const files = await readdir(dir).catch(() => []);
    // The first temperature is the package's or the drive's composite reading.
    const first = number(await read(join(dir, "temp1_input")));
    if (name !== null && CPU_SENSORS.has(name) && first !== undefined) thermal.cpuTempC = Math.max(thermal.cpuTempC ?? 0, Math.round(first / 1000));
    if (name === "nvme" && first !== undefined) thermal.nvmeTempC = Math.max(thermal.nvmeTempC ?? 0, Math.round(first / 1000));
    for (const fan of files.filter((file) => /^fan\d+_input$/.test(file))) {
      const rpm = number(await read(join(dir, fan)));
      if (rpm !== undefined) thermal.fanRpm = Math.max(thermal.fanRpm ?? 0, rpm);
    }
  }
  const cpuDir = join(sys, "devices", "system", "cpu");
  const clocks: number[] = [];
  for (const cpu of (await readdir(cpuDir).catch(() => [])).filter((entry) => /^cpu\d+$/.test(entry))) {
    const kHz = number(await read(join(cpuDir, cpu, "cpufreq", "scaling_cur_freq")));
    if (kHz !== undefined) clocks.push(kHz / 1000);
  }
  if (clocks.length > 0) thermal.cpuMHz = Math.round(clocks.reduce((sum, mhz) => sum + mhz, 0) / clocks.length);
  return thermal;
}
