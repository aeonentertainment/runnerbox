import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { announceInterfaces, type LinkFacts } from "./interfaces.ts";
import type { HostFacts } from "./plan.ts";
import { announceRecord } from "./record.ts";

// Reads what the plan needs from this machine. Every read is a local file or the OS, and any that
// fails counts as the answer that announces less.

const linuxLink = (name: string): LinkFacts | null => {
  // Names come from the OS, but one with a path in it is never read.
  if (!/^[\w.:-]+$/.test(name)) return null;
  const dir = join("/sys/class/net", name);
  try {
    const read = (file: string) => readFileSync(join(dir, file), "utf8").trim();
    return { physical: existsSync(join(dir, "device")), flags: Number.parseInt(read("flags"), 16), operstate: read("operstate") };
  } catch {
    return null;
  }
};

// Docker and Podman each leave a marker file at the root of a container.
const inContainer = () => existsSync("/.dockerenv") || existsSync("/run/.containerenv");

// The inodes of this process's own sockets, so its announcer never counts as the system's responder.
const ownSockets = () => {
  try {
    return new Set(readdirSync("/proc/self/fd").flatMap((fd) => /^socket:\[(\d+)\]$/.exec(readlinkSync(join("/proc/self/fd", fd)))?.[1] ?? []));
  } catch {
    return new Set<string>();
  }
};

// Whether a responder of this machine's own answers for its name: always on macOS, and on Linux
// when some other program holds UDP port 5353, as Avahi or systemd-resolved with mDNS on do.
export const linuxResponder = (tables: ReadonlyArray<string>, own: ReadonlySet<string>) =>
  tables.some((table) =>
    table
      .split("\n")
      .slice(1)
      .some((line) => {
        const fields = line.trim().split(/\s+/);
        return /:14E9$/.test(fields[1] ?? "") && !own.has(fields[9] ?? "");
      }),
  );

const systemResponder = () => {
  if (process.platform === "darwin") return true;
  if (process.platform !== "linux") return false;
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  return linuxResponder([read("/proc/net/udp"), read("/proc/net/udp6")], ownSockets());
};

export const readHostFacts = (): HostFacts => ({
  inContainer: inContainer(),
  record: announceRecord(hostname()),
  systemResponder: systemResponder(),
  interfaces: announceInterfaces(process.platform, networkInterfaces(), linuxLink),
});
