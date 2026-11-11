import { setTimeout as wait } from "node:timers/promises";
import { refusePublicScope } from "../github/public-scope.ts";
import { mintRegistration } from "../github/runner-registration.ts";
import { runInVm } from "../vm/run-in-vm.ts";
import { dockerRunCommand } from "./docker-command.ts";
import { loadLauncherConfig } from "./launcher-config.ts";
import { runSlots } from "./run-slots.ts";
import { readTokenFile } from "./token-file.ts";

export async function startRunners(configPath: string) {
  const config = await loadLauncherConfig(configPath);

  await runSlots(config.name, config.slots, {
    // Checked for every job, because a repository can be made public while this is running.
    mint: async (runnerName) => {
      const token = await readTokenFile(config.tokenFile);
      if (!config.allowPublicRepos) await refusePublicScope(config.scope, token);
      return mintRegistration({ scope: config.scope, token, runnerName, label: config.label });
    },
    runContainer: (slot, secret) =>
      runInVm({ vm: config.vm, command: dockerRunCommand(config, slot), secret }),
    wait: async (ms) => void (await wait(ms)),
    now: Date.now,
    log: console.log,
  });
}
