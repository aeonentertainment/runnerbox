import type { Probe } from "../setup/probe.ts";
import type { Machine } from "./sizing.ts";

// libvirt's default pool, where the VM's disk goes, is under /var/lib/libvirt.
const POOL_FILESYSTEM = "/var";

// The memory, CPUs and disk the sizing suggestions start from. Null when one can't be read, so
// init asks without a suggestion it can't back.
export async function readMachine(probe: Probe): Promise<Machine | null> {
  const meminfo = (await probe.read("/proc/meminfo")) ?? "";
  const totalKiB = Number(/^MemTotal:\s+(\d+) kB$/m.exec(meminfo)?.[1]);
  const cpus = Number((await probe.run("nproc", [])).stdout.trim());
  const df = await probe.run("df", ["-B1", "--output=avail", POOL_FILESYSTEM]);
  const freeBytes = Number(df.stdout.trim().split("\n").at(-1));
  if (!(totalKiB > 0) || !(cpus > 0) || df.code !== 0 || !(freeBytes >= 0)) return null;
  return { memoryMiB: Math.floor(totalKiB / 1024), cpus, diskFreeGiB: Math.floor(freeBytes / 1024 ** 3) };
}
