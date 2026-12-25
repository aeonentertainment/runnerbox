import { join } from "node:path";
import { shellQuote } from "../../launcher/docker-command.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { runWithLibvirt } from "../libvirt-group.ts";
import { readMade, updateMade } from "../made.ts";
import { removeVmScript } from "../remove-vm-script.ts";
import { inVm, vmLogin } from "../vm-login.ts";

const setVm = (context: InitContext, name: string, state: "creating" | "made") => updateMade(context.paths.made, (made) => ({ ...made, vm: { name, state } }));

// Runs create.sh, which `vm render` wrote. Done once create.sh finished, waiting out the first
// boot, and the VM still lets init's key in. A VM init started and didn't finish, cut short or
// failed on its first boot, is removed first and made again; leftovers init didn't make are
// create.sh's to refuse.
export const createVm: InitStep = {
  id: "create-vm",
  title: "Create the VM",
  minutes: [3, 15],
  done: async (context) => (await readMade(context.paths.made)).vm?.state === "made" && (await context.system.run("ssh", inVm(await vmLogin(context), "true"))).code === 0,
  prepare: async (context) => {
    const { paths, prompter } = context;
    const half = (await readMade(paths.made)).vm;
    if (half?.state === "creating") prompter.say(`An earlier run didn't finish making the VM ${half.name}. Init removes what that run made, then makes it again.`);
    prompter.say(`The VM is made by ${join(paths.vmDir, "create.sh")}, as you, with the libvirt group. Read it if you like. It:`);
    for (const line of [
      "checks nothing is left from an earlier VM, and stops if something is",
      "downloads Ubuntu's cloud image and checks its sha256",
      "defines the VM's firewall, reserves its address in libvirt's default network, and boots it",
      "waits for its first boot to install Docker and sysbox, and pins its SSH host key",
    ]) prompter.say(`  ${line}`);
    return prompter.confirm("Run create.sh when the questions are done?", true);
  },
  run: async (context) => {
    const { paths } = context;
    const config = await loadVmConfig(paths.vmConfig);
    const earlier = (await readMade(paths.made)).vm?.state;
    // Finished once, so it's there to be started rather than made again over the top.
    if (earlier === "made") throw new Error(`The VM ${config.name} init made doesn't answer SSH. Start it with virsh -c qemu:///system start ${config.name}, or run init --undo and then init again.`);
    if (earlier === "creating") await runWithLibvirt(context, "Removing the VM an earlier run left", ["bash", "-c", removeVmScript(config)]);
    await setVm(context, config.name, "creating");
    await runWithLibvirt(context, "create.sh", ["bash", join(paths.vmDir, "create.sh")]);
    await setVm(context, config.name, "made");
  },
  print: async ({ paths }) => [`# Create the VM. Read it first.\n${shellQuote(join(paths.vmDir, "create.sh"))}`],
};
