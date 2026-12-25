import { shellQuote } from "../launcher/docker-command.ts";
import { sshArgs, type Vm } from "../vm/run-in-vm.ts";
import { loadVmConfig } from "../vm/vm-config.ts";
import type { InitContext } from "./init-step.ts";

// How `up` will log in to the VM: as ci, at the address its config reserves, with init's key and
// the host key create.sh pins.
export async function vmLogin({ paths }: InitContext): Promise<Vm> {
  const { network } = await loadVmConfig(paths.vmConfig);
  return { host: `ci@${network.address}`, keyFile: paths.key, knownHostsFile: paths.knownHosts };
}

// ssh's arguments for one command in the VM, giving up on a VM that isn't there within 10 seconds.
export const inVm = (vm: Vm, command: string) => ["-o", "ConnectTimeout=10", ...sshArgs(vm, command)];

// The same, as a line to paste.
export const sshLine = (vm: Vm, command: string) => ["ssh", ...inVm(vm, command)].map(shellQuote).join(" ");
