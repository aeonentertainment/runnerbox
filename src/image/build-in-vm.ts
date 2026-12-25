import { type ChildProcess, spawn } from "node:child_process";
import type { VmInstall } from "../launcher/launcher-config.ts";
import { shellQuote } from "../launcher/docker-command.ts";
import { sshArgs } from "../vm/run-in-vm.ts";

// `context` is a folder here, streamed in, or `{ git }`, a URL Docker fetches in the VM. `label`
// marks what built the image.
type Build = { vm: VmInstall["vm"]; context: string | { git: string }; tag: string; noCache?: boolean; label?: string; tarBinary?: string; sshBinary?: string };

// A process's exit code, or null when it couldn't start or was killed.
const exitOf = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code));
  });

// Streams the build context from the host into `docker build` in the VM, so the VM never needs a
// copy of the project, or has Docker fetch it from a git URL. Build output goes to this process's stdout and stderr. `noCache` runs every
// step again, so a scheduled rebuild gets today's packages rather than cached layers.
export async function buildInVm(build: Build) {
  return (await buildOutcome(build)) === "built";
}

// How a build ended: `lost` when ssh itself failed (exit 255), as when the connection dropped, so
// the build may or may not have finished and tagged the image in the VM.
export async function buildOutcome({ vm, context, tag, noCache = false, label, tarBinary = "tar", sshBinary = "ssh" }: Build): Promise<"built" | "failed" | "lost"> {
  const flags = `${noCache ? " --no-cache" : ""}${label === undefined ? "" : ` --label ${shellQuote(label)}`}`;
  const from = typeof context === "string" ? "-" : shellQuote(context.git);
  const ssh = spawn(sshBinary, sshArgs(vm, `docker build${flags} -t ${shellQuote(tag)} ${from}`), {
    stdio: [typeof context === "string" ? "pipe" : "ignore", "inherit", "inherit"],
  });
  const ended = (code: number | null) => (code === 0 ? "built" : code === 255 ? "lost" : "failed");
  if (typeof context !== "string") return ended(await exitOf(ssh));
  const tar = spawn(tarBinary, ["-C", context, "-cf", "-", "."], { stdio: ["ignore", "pipe", "inherit"] });
  ssh.stdin?.on("error", () => {});
  if (ssh.stdin) tar.stdout.pipe(ssh.stdin);
  // A tar that never started never ends the pipe, so end it here and let docker see a bad context.
  tar.on("error", () => ssh.stdin?.end());

  const [tarCode, sshCode] = await Promise.all([exitOf(tar), exitOf(ssh)]);
  return tarCode === 0 ? ended(sshCode) : "failed";
}
