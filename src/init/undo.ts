import { rm } from "node:fs/promises";
import { join } from "node:path";
import { loadVmConfig } from "../vm/vm-config.ts";
import { fileExists } from "./file-exists.ts";
import type { InitContext } from "./init-step.ts";
import { InitStop } from "./init-stop.ts";
import { withLibvirt } from "./libvirt-group.ts";
import { removeVmScript } from "./remove-vm-script.ts";
import { SERVICE, servicePaths } from "./service-unit.ts";

type Removal = { what: string; remove: () => Promise<void> };

// `runnerbox init --undo`: lists exactly what init made that's still here, asks, then removes it,
// the service first so its runners drain. What the machine's fixes changed stays, and is said.
export async function undoInit(context: InitContext) {
  const { paths, prompter, system } = context;
  const removals: Removal[] = [];
  const { dropIn } = servicePaths(paths.units);
  if (await fileExists(dropIn)) {
    removals.push({
      what: `the service ${SERVICE}, stopped and disabled, which drains it: busy jobs finish first. Then its drop-in, ${dropIn}`,
      remove: async () => {
        await system.run("systemctl", ["--user", "disable", "--now", SERVICE]);
        await rm(join(dropIn, ".."), { recursive: true, force: true });
        await system.run("systemctl", ["--user", "daemon-reload"]);
      },
    });
  }
  if (await fileExists(paths.vmConfig)) {
    const vm = await loadVmConfig(paths.vmConfig);
    const script = removeVmScript(vm);
    removals.push({
      what: `the VM ${vm.name}, its disk and seed volumes in the ${vm.pool} pool, its firewall filter and its address's reservation, where they exist, with this script:\n\n${script}`,
      remove: async () => {
        const how = await withLibvirt(context, script);
        if ("problem" in how) throw new InitStop(how.problem);
        const [command, args] = how.run;
        const { code, tail } = await system.stream(command, args);
        if (code !== 0) throw new Error(`Removing the VM exited with ${code}. Its last lines:\n${tail.join("\n")}`);
      },
    });
  }
  for (const path of [paths.runnerConfig, paths.token, paths.vmConfig, paths.vmDir, paths.key, `${paths.key}.pub`, paths.answers]) {
    if (await fileExists(path)) removals.push({ what: path, remove: () => rm(path, { recursive: true, force: true }) });
  }

  if (removals.length === 0) return prompter.say("Nothing runnerbox init made is here.");
  prompter.say("runnerbox init --undo removes:");
  for (const { what } of removals) prompter.say(`  ${what}`);
  prompter.say("It leaves what the machine's fixes changed, such as the libvirt packages, your groups and linger, and the systemd template runnerbox@.service.");
  if (!(await prompter.confirm("Remove all of that?", false))) throw new InitStop("Nothing was removed.");
  for (const { remove } of removals) await remove();
  prompter.say("Removed.");
}
