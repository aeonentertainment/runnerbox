import { type } from "arktype";
import example from "../../../runnerbox.vm.example.json" with { type: "json" };
import { VmConfig } from "../../vm/vm-config.ts";
import { answeredFile } from "../answered-file.ts";
import { INIT_INSTALL } from "../init-paths.ts";
import type { InitContext } from "../init-step.ts";
import { readMachine } from "../read-machine.ts";
import { sizeInstall } from "../sizing.ts";

// The VM's config from the answers: the example's pinned image, libvirt's default network and
// pool, and the chosen size.
export async function expectedVmConfig({ paths, answers, probe }: InitContext) {
  const { size, slots } = await answers();
  const machine = await readMachine(probe);
  if (!machine) throw new Error("Couldn't read this machine's memory, CPUs or free disk to size the VM by.");
  const config = VmConfig({ ...example, name: INIT_INSTALL, ...sizeInstall(machine, size, slots).vm, sshPublicKeyFile: `${paths.key}.pub` });
  if (config instanceof type.errors) throw new Error(`The VM's config came out invalid: ${config.summary}`);
  return config;
}

export const vmConfig = answeredFile({ id: "vm-config", title: "Write the VM's config", path: ({ paths }) => paths.vmConfig, expected: expectedVmConfig, mode: 0o644 });
