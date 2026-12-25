import { execFile } from "node:child_process";
import { runWithSecret } from "../launcher/run-with-secret.ts";

// The VM from the config, or a job VM at another address with the same login. A job VM is a copy
// of the builder, so it has the builder's host key, which known_hosts lists under `hostKeyAlias`.
export type Vm = { host: string; keyFile: string; knownHostsFile: string; hostKeyAlias?: string };

type VmCommand = {
  vm: Vm;
  command: string;
  // Sent over stdin, because arguments are visible to other processes on both machines.
  secret: string;
  // A file descriptor for the command's stderr, which otherwise goes to this process's own.
  stderr?: number | "inherit";
  sshBinary?: string;
};

// No agent or X11 forwarding: root in the VM, or a job that escapes to it, could use either to reach
// back to this machine, whatever the user's own ssh config says.
export function sshArgs(vm: Vm, command: string) {
  return [
    "-a", "-x",
    "-i", vm.keyFile,
    "-o", "IdentitiesOnly=yes",
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${vm.knownHostsFile}`,
    ...(vm.hostKeyAlias ? ["-o", `HostKeyAlias=${vm.hostKeyAlias}`] : []),
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=4",
    vm.host,
    command,
  ];
}

// Runs a command over SSH until it ends, and returns its exit code. Null means SSH itself couldn't
// start or was killed. Ending SSH doesn't stop a container the command started.
export const runInVm = ({ vm, command, secret, stderr, sshBinary = "ssh" }: VmCommand) =>
  runWithSecret(sshBinary, sshArgs(vm, command), secret, stderr);

// Runs a short command over SSH and returns its stdout. Fails if it exits non-zero or takes over
// 20 seconds, so a hung VM can't stall a slot.
export function readFromVm({ vm, command, sshBinary = "ssh" }: Omit<VmCommand, "secret" | "stderr">) {
  return new Promise<string>((resolve, reject) => {
    execFile(sshBinary, ["-o", "ConnectTimeout=10", ...sshArgs(vm, command)], { timeout: 20_000 }, (error, stdout) =>
      error ? reject(new Error(`ssh ${command} failed: ${error.message.split("\n")[0]}`)) : resolve(stdout),
    );
  });
}
