import { readdir, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileExists } from "./file-exists.ts";
import type { InitContext } from "./init-step.ts";
import { InitStop } from "./init-stop.ts";
import { runWithLibvirt } from "./libvirt-group.ts";
import { readMade, updateMade } from "./made.ts";
import { ownedVm } from "./owned-vm.ts";
import { removeVmScript } from "./remove-vm-script.ts";
import { SERVICE, servicePaths } from "./service-unit.ts";

type Removal = { what: string; remove: () => Promise<void> };

const INSTANCE = /^runnerbox@.+\.service(\.d)?$/;

// Whether another install runs from the template: an instance enabled at boot, or one with drop-ins.
async function otherInstances(units: string) {
  const names = [...(await readdir(units).catch(() => [])), ...(await readdir(join(units, "default.target.wants")).catch(() => []))];
  return names.some((name) => INSTANCE.test(name) && name !== SERVICE && name !== `${SERVICE}.d`);
}

// `runnerbox init --undo`: lists what init's record says it made and is still here, asks, then
// removes it, the service first so its runners drain. Files a person made at the same paths
// aren't in the record, so they stay. Each removal leaves the record, so a failure part way
// says what's left and a second run finishes.
export async function undoInit(context: InitContext) {
  const { paths, prompter, system } = context;
  const made = await readMade(paths.made);
  const removals: Removal[] = [];
  if (made.service) {
    const { dropIn, template } = servicePaths(paths.units);
    const wroteTemplate = made.service.wroteTemplate;
    removals.push({
      what: `the service ${SERVICE}, stopped and disabled, which drains it: busy jobs finish first. Then its drop-in${wroteTemplate ? ` and ${template}` : ""}`,
      remove: async () => {
        const stopped = await system.run("systemctl", ["--user", "disable", "--now", SERVICE]);
        if (stopped.code !== 0) throw new Error(`systemctl --user disable --now ${SERVICE} exited with ${stopped.code}: ${stopped.stderr.trim()}`);
        // Only init's drop-in: another beside it, such as one a person added, stays.
        await rm(dropIn, { force: true });
        await rmdir(dirname(dropIn)).catch(() => {});
        // The template is shared: another install's instance, enabled or with a drop-in, keeps it.
        if (wroteTemplate && !(await otherInstances(paths.units))) await rm(template, { force: true });
        await system.run("systemctl", ["--user", "daemon-reload"]);
        await updateMade(paths.made, ({ service: _, ...rest }) => rest);
      },
    });
  }
  const vm = await ownedVm(paths);
  if (vm) {
    const script = removeVmScript(vm);
    removals.push({
      what: `the VM ${vm.name}, its disk and seed volumes in the ${vm.pool} pool, its firewall filter and its address's reservation, where they exist, with this script:\n\n${script}`,
      remove: async () => {
        await runWithLibvirt(context, "Removing the VM", ["bash", "-c", script]);
        await updateMade(paths.made, ({ vm: _, ...rest }) => rest);
      },
    });
  }
  for (const path of made.files) {
    if (!(await fileExists(path))) continue;
    removals.push({
      what: path,
      remove: async () => {
        await rm(path, { recursive: true, force: true });
        await updateMade(paths.made, (now) => ({ ...now, files: now.files.filter((each) => each !== path) }));
      },
    });
  }

  if (removals.length === 0) {
    await rm(paths.made, { force: true });
    return prompter.say("Nothing runnerbox init made is here.");
  }
  prompter.say("runnerbox init --undo removes what init made:");
  for (const { what } of removals) prompter.say(`  ${what}`);
  prompter.say("It leaves what the machine's fixes changed, such as the libvirt packages, your groups and linger, and anything init found already there.");
  if (!(await prompter.confirm("Remove all of that?", false))) throw new InitStop("Nothing was removed.");
  for (const [index, { what, remove }] of removals.entries()) {
    try {
      await remove();
    } catch (error) {
      const left = removals.slice(index).map((each) => `  ${each.what.split("\n")[0]}`);
      throw new Error(`Couldn't remove ${what.split("\n")[0]}: ${error instanceof Error ? error.message : error}\nStill here:\n${left.join("\n")}\nRun init --undo again once that's fixed.`);
    }
  }
  await rm(paths.made, { force: true });
  prompter.say("Removed.");
}
