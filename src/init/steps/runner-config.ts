import { mkdir, writeFile } from "node:fs/promises";
import { loadLauncherConfig, parseLauncherConfig } from "../../launcher/launcher-config.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import { fileExists } from "../file-exists.ts";
import { INIT_INSTALL } from "../init-paths.ts";
import type { InitStep } from "../init-step.ts";
import { readMachine } from "../read-machine.ts";
import { sizeInstall } from "../sizing.ts";

// The config `up` runs from, checked as `up` checks it. One kind of runner on the base image,
// registered with the token file. A config already there is kept as it is.
export const runnerConfig: InitStep = {
  id: "runner-config",
  title: "Write the runners' config",
  done: async ({ paths }) => (await fileExists(paths.runnerConfig)) && (await loadLauncherConfig(paths.runnerConfig).then(() => true)),
  run: async ({ paths, answers, probe }) => {
    const { scope, label, size, slots } = await answers();
    const machine = await readMachine(probe);
    if (!machine) throw new Error("Couldn't read this machine's memory, CPUs or free disk to size the runners by.");
    const { limits, memoryFloor } = sizeInstall(machine, size, slots);
    // The VM's address as its own config has it, in case that was edited.
    const { network } = await loadVmConfig(paths.vmConfig);
    const config = parseLauncherConfig({
      name: INIT_INSTALL,
      scope,
      tokenFile: paths.token,
      vm: { host: `ci@${network.address}`, keyFile: paths.key, knownHostsFile: paths.knownHosts },
      memoryFloor,
      runners: [{ name: "linux", label, slots, image: "runnerbox-base", limits, env: {} }],
    });
    await mkdir(paths.config, { recursive: true, mode: 0o700 });
    await writeFile(paths.runnerConfig, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  },
};
