import { spawn } from "node:child_process";
import type { SshRoute } from "@runnerbox/client-runtime";
import { configArgs } from "../ssh/command.ts";
import type { ProbeTarget } from "./reachProbe.ts";

// Where ssh really went for a route, from `ssh -G`, which reads ssh's own config and connects to
// nothing. Null through a jump host or proxy command, whose machine the app can't try directly.
export function targetFromConfig(output: string): ProbeTarget | null {
  const values = new Map(output.split(/\r?\n/).map((line) => [line.slice(0, line.indexOf(" ")).toLowerCase(), line.slice(line.indexOf(" ") + 1).trim()]));
  if (["proxyjump", "proxycommand"].some((key) => (values.get(key) ?? "none") !== "none")) return null;
  const host = values.get("hostname") ?? "";
  const port = Number(values.get("port"));
  if (!/^[^\s/]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

// `signal` stops it early.
export type RunConfig = (args: ReadonlyArray<string>, signal?: AbortSignal) => Promise<string>;
const MOST = 64 * 1024;
export const runConfig: RunConfig = (args, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.platform === "win32" ? "ssh.exe" : "ssh", args, { stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, ...(signal ? { signal } : {}) });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out = (out + chunk).slice(0, MOST)));
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`ssh -G exited with ${code}`))));
  });

// Null too when ssh's config can't be read.
export const sshTarget = (route: SshRoute, run: RunConfig = runConfig) =>
  Promise.resolve()
    .then(() => run(configArgs(route)))
    .then(targetFromConfig, () => null);
