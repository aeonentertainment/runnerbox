import { parseLauncherConfig } from "../../launcher/launcher-config.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import { answeredFile } from "../answered-file.ts";
import { INIT_INSTALL } from "../init-paths.ts";
import type { InitContext } from "../init-step.ts";
import { readMachine } from "../read-machine.ts";
import { sizeInstall } from "../sizing.ts";

// The config `up` runs from, checked as `up` checks it: one kind of runner, on runnerbox-dev if
// the answers chose it, registered as the GitHub step settled, reaching the VM at the address its
// config has.
async function expectedRunnerConfig({ paths, answers, probe }: InitContext) {
  const { scope, label, size, slots, registration, devImage } = await answers();
  const machine = await readMachine(probe);
  if (!machine) throw new Error("Couldn't read this machine's memory, CPUs or free disk to size the runners by.");
  const { limits, memoryFloor } = sizeInstall(machine, size, slots);
  const { network } = await loadVmConfig(paths.vmConfig);
  return parseLauncherConfig({
    name: INIT_INSTALL,
    scope,
    ...(registration === "app" ? { githubApp: true } : { tokenFile: paths.token }),
    vm: { host: `ci@${network.address}`, keyFile: paths.key, knownHostsFile: paths.knownHosts },
    memoryFloor,
    runners: [{ name: "linux", label, slots, image: devImage ? "runnerbox-dev" : "runnerbox-base", limits, env: {} }],
  });
}

export const runnerConfig = answeredFile({ id: "runner-config", title: "Write the runners' config", path: ({ paths }) => paths.runnerConfig, expected: expectedRunnerConfig, mode: 0o600 });
