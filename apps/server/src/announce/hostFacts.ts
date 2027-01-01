import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { announceInterfaces, type LinkFacts } from "./interfaces.ts";
import type { HostFacts } from "./plan.ts";

// Reads what the plan needs from this machine. Every read is a local file, the OS or this machine's
// own mDNS responder, and any that fails counts as the answer that announces less.

const ASK_MS = 2_000;
const AVAHI_SOCKET = "/run/avahi-daemon/socket";

const linuxLink = (name: string): LinkFacts | null => {
  // Names come from the OS, but one with a path in it is never read.
  if (!/^[\w.-]+$/.test(name)) return null;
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

// Avahi's answer to RESOLVE-ADDRESS on its local socket, "+ <interface> <protocol> <name>", read as
// the name it publishes for that address, or null for anything else.
export function avahiName(reply: string) {
  const name = /^\+ -?\d+ -?\d+ (\S+)$/.exec(reply.split("\n")[0] ?? "")?.[1];
  return name?.toLowerCase().endsWith(".local") ? name.slice(0, -".local".length) : null;
}

// The name Avahi publishes for one of this machine's addresses, after any rename on a conflict,
// asked on its local socket. Null when Avahi isn't running, hangs up, or hasn't answered in full
// within the deadline, however it dribbles. A test passes its own socket and a shorter deadline.
export const askAvahi = (address: string, path = AVAHI_SOCKET, withinMs = ASK_MS) =>
  new Promise<string | null>((resolve) => {
    const socket = connect(path);
    let reply = "";
    const deadline = setTimeout(() => done(null), withinMs);
    const done = (name: string | null) => {
      clearTimeout(deadline);
      socket.destroy();
      resolve(name);
    };
    socket.on("error", () => done(null));
    // Avahi stopping mid-question closes without an error.
    socket.on("close", () => done(null));
    socket.on("connect", () => socket.write(`RESOLVE-ADDRESS ${address}\n`));
    socket.on("data", (chunk) => {
      reply += chunk.toString("utf8");
      if (reply.includes("\n") || reply.length > 1024) done(avahiName(reply));
    });
  });

// The Bonjour name mDNSResponder answers for, which can differ from the host name.
const askMacOs = () =>
  new Promise<string | null>((resolve) =>
    execFile("/usr/sbin/scutil", ["--get", "LocalHostName"], { timeout: ASK_MS }, (error, stdout) => resolve(error ? null : stdout.trim() || null)),
  );

export const readHostFacts = async (): Promise<HostFacts> => {
  const interfaces = announceInterfaces(process.platform, networkInterfaces(), linuxLink);
  const first = interfaces[0];
  const responderName = process.platform === "darwin" ? await askMacOs() : process.platform === "linux" && first !== undefined ? await askAvahi(first.address) : null;
  const responder = responderName === null ? null : process.platform === "darwin" ? "mdnsresponder" : "avahi";
  return { inContainer: inContainer(), hostName: hostname() || null, responderName, responder, interfaces };
};
