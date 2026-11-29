import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Who on this host uses the CPU: each VM, each system service and each of the user's own services,
// from cgroup v2's per-unit CPU time, which needs no root. Two readings `intervalMs` apart give
// cores in use; what no listed unit accounts for is "everything else".
export type CpuUser = { name: string; kind: "vm" | "service" | "user-service" | "session" | "rest"; cores: number };

type Reading = Map<string, { name: string; kind: CpuUser["kind"]; usec: number }>;

// systemd escapes `-` and other bytes as `\xNN` in unit names.
const unescape = (name: string) => name.replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

async function usec(dir: string) {
  const text = await readFile(join(dir, "cpu.stat"), "utf8").catch(() => "");
  const match = /^usage_usec (\d+)$/m.exec(text);
  return match?.[1] === undefined ? null : Number(match[1]);
}

const UNIT = /\.(service|scope|slice)$/;

const children = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

// A unit's name as a person reads it: `machine-qemu-4-runnerbox.scope` is the VM `runnerbox`,
// `app-t3code.slice/t3code.service` is `t3code`.
function label(unit: string, kind: CpuUser["kind"]) {
  const plain = unescape(unit);
  if (kind === "vm") return plain.replace(/^machine-qemu-\d+-/, "").replace(/\.scope$/, "");
  return plain.replace(/\.(service|scope|slice)$/, "").replace(/^app-/, "").replace(/-\d+$/, "");
}

async function read(root: string, uid: number): Promise<{ total: number | null; units: Reading }> {
  const units: Reading = new Map();
  const add = async (dir: string, unit: string, kind: CpuUser["kind"]) => {
    const used = await usec(join(dir, unit));
    if (used !== null) units.set(`${dir}/${unit}`, { name: label(unit, kind), kind, usec: used });
  };
  const machines = join(root, "machine.slice");
  for (const unit of await children(machines)) await add(machines, unit, "vm");
  const system = join(root, "system.slice");
  for (const unit of (await children(system)).filter((each) => UNIT.test(each))) await add(system, unit, "service");
  // The user's own services sit in app.slice, some inside a slice of their own.
  const apps = join(root, "user.slice", `user-${uid}.slice`, `user@${uid}.service`, "app.slice");
  for (const unit of (await children(apps)).filter((each) => UNIT.test(each))) {
    const inner = unit.endsWith(".slice") ? (await children(join(apps, unit))).filter((each) => UNIT.test(each)) : [];
    if (inner.length === 0) await add(apps, unit, "user-service");
    for (const each of inner) await add(join(apps, unit), each, "user-service");
  }
  const user = join(root, "user.slice", `user-${uid}.slice`);
  for (const unit of (await children(user)).filter((each) => each.startsWith("session-"))) await add(user, unit, "session");
  return { total: await usec(root), units };
}

export async function cpuByUnit({ root = "/sys/fs/cgroup", uid = process.getuid?.() ?? 0, intervalMs = 2000, wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)), top = 8 } = {}): Promise<CpuUser[]> {
  const before = await read(root, uid);
  await wait(intervalMs);
  const after = await read(root, uid);
  const cores = (from: number, to: number) => Math.max(0, (to - from) / (intervalMs * 1000));
  const users: CpuUser[] = [];
  for (const [path, now] of after.units) {
    const then = before.units.get(path);
    if (then) users.push({ name: now.name, kind: now.kind, cores: cores(then.usec, now.usec) });
  }
  const listed = users.toSorted((a, b) => b.cores - a.cores).slice(0, top);
  if (before.total === null || after.total === null) return listed;
  const rest = cores(before.total, after.total) - listed.reduce((sum, user) => sum + user.cores, 0);
  return [...listed, { name: "everything else", kind: "rest", cores: Math.max(0, rest) }];
}
