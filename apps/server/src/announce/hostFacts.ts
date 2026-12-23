import { existsSync, readFileSync } from "node:fs";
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
    return { physical: existsSync(join(dir, "device")), flags: Number.parseInt(readFileSync(join(dir, "flags"), "utf8").trim(), 16) };
  } catch {
    return null;
  }
};

// Docker and Podman each leave a marker file at the root of a container.
const inContainer = () => existsSync("/.dockerenv") || existsSync("/run/.containerenv");

// macOS always runs mDNSResponder. On Linux, Avahi is the responder that holds the host's name.
const systemResponder = () => process.platform === "darwin" || existsSync("/run/avahi-daemon/pid") || existsSync("/var/run/avahi-daemon/pid");

export const readHostFacts = (): HostFacts => ({
  inContainer: inContainer(),
  record: announceRecord(hostname(), systemResponder()),
  interfaces: announceInterfaces(process.platform, networkInterfaces(), linuxLink),
});
