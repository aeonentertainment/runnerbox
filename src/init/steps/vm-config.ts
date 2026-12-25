import { mkdir, writeFile } from "node:fs/promises";
import { type } from "arktype";
import example from "../../../runnerbox.vm.example.json" with { type: "json" };
import { loadVmConfig, VmConfig } from "../../vm/vm-config.ts";
import { fileExists } from "../file-exists.ts";
import { INIT_INSTALL } from "../init-paths.ts";
import type { InitStep } from "../init-step.ts";
import { readMachine } from "../read-machine.ts";
import { sizeInstall } from "../sizing.ts";

// The VM's config: the example's pinned image, libvirt's default network and pool, and the size
// the answers chose. A config already there is kept as it is, edits included.
export const vmConfig: InitStep = {
  id: "vm-config",
  title: "Write the VM's config",
  done: async ({ paths }) => (await fileExists(paths.vmConfig)) && (await loadVmConfig(paths.vmConfig).then(() => true)),
  run: async ({ paths, answers, probe }) => {
    const { size, slots } = await answers();
    const machine = await readMachine(probe);
    if (!machine) throw new Error("Couldn't read this machine's memory, CPUs or free disk to size the VM by.");
    const config = VmConfig({
      ...example,
      name: INIT_INSTALL,
      ...sizeInstall(machine, size, slots).vm,
      sshPublicKeyFile: `${paths.key}.pub`,
    });
    if (config instanceof type.errors) throw new Error(`The VM's config came out invalid: ${config.summary}`);
    await mkdir(paths.config, { recursive: true, mode: 0o700 });
    await writeFile(paths.vmConfig, `${JSON.stringify(config, null, 2)}\n`);
  },
};
