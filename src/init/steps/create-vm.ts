import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { shellQuote } from "../../launcher/docker-command.ts";
import { loadVmConfig } from "../../vm/vm-config.ts";
import { InitStop } from "../init-stop.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { runWithLibvirt, withLibvirt } from "../libvirt-group.ts";
import { type Made, readMade, updateMade } from "../made.ts";
import { ownedVm } from "../owned-vm.ts";
import { removeVmScript } from "../remove-vm-script.ts";
import { SERVICE } from "../service-unit.ts";
import { inVm, vmLogin } from "../vm-login.ts";

type Vm = NonNullable<Made["vm"]>;
// Stops the runners before the VM they run in goes. Stopping drains: busy jobs finish first, for as
// long as the unit allows. It's asked even when the unit isn't active, since one still draining from
// a run cut short says "deactivating", and a stop waits for that drain too.
async function stopRunners({ system, prompter, paths }: InitContext) {
  if (!(await readMade(paths.made)).service) return;
  prompter.say("  Stopping the runners first, letting busy jobs finish, for up to 30 minutes.");
  const { code, stderr } = await system.run("systemctl", ["--user", "stop", SERVICE]);
  if (code !== 0) throw new Error(`systemctl --user stop ${SERVICE} exited with ${code}: ${stderr.trim()}`);
}

const setVm = (context: InitContext, vm: Vm | null) => updateMade(context.paths.made, ({ vm: _, ...made }) => (vm ? { ...made, vm } : made));

const HAND_MADE = (name: string) =>
  `A VM, filter, volume or address reservation called ${name} was already here, and init didn't make it, so init changes and removes none of it. Init only sets up a machine from the start: keep running this one as you set it up, or remove those by Rebuilding in docs/linux-runners.md and run init again.`;

// Runs create.sh, which `vm render` wrote. Done once create.sh finished, waiting out the first
// boot, and the VM still lets init's key in. A VM init began making and didn't finish, cut short
// or failed on its first boot, is removed by the values init recorded and made again. One that was
// here already is create.sh's to refuse, and init stops there.
export const createVm: InitStep = {
  id: "create-vm",
  title: "Create the VM",
  minutes: [3, 15],
  done: async (context) => (await ownedVm(context.paths))?.state === "made" && (await context.system.run("ssh", inVm(await vmLogin(context), "true"))).code === 0,
  prepare: async (context) => {
    const { paths, prompter } = context;
    const half = await ownedVm(paths);
    if (half?.state === "creating") prompter.say(`An earlier run didn't finish making the VM ${half.name}. Init removes what that run made, then makes it again.`);
    if (half?.state === "resizing") prompter.say(`Init stops the runners, letting busy jobs finish, removes the VM ${half.name}, then makes it again at the new size.`);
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
    const { paths, system } = context;
    const owned = await ownedVm(paths);
    // Finished once, so it's there to be started rather than made again over the top.
    if (owned?.state === "made") throw new Error(`The VM ${owned.name} init made doesn't answer SSH. Start it with virsh -c qemu:///system start ${owned.name}, or run init --undo and then init again.`);
    if (owned) {
      await stopRunners(context);
      await runWithLibvirt(context, "Removing the VM", ["bash", "-c", removeVmScript(owned)]);
    }
    const marker = join(paths.vmDir, "started");
    await rm(marker, { force: true });
    const config = await loadVmConfig(paths.vmConfig);
    // create.sh writes this run's ID into its marker once nothing was in the way, so only a VM this
    // very run began is init's.
    const launch = randomBytes(8).toString("hex");
    const how = await withLibvirt(context, ["env", `RUNNERBOX_LAUNCH=${launch}`, "bash", join(paths.vmDir, "create.sh")]);
    if ("problem" in how) throw new Error(how.problem);
    const vm: Vm = { name: config.name, pool: config.pool, network: config.network.name, address: config.network.address, launch, state: "launched" };
    await setVm(context, vm);

    const { code, tail } = await system.stream(...how.run);
    if (code === 0) {
      await setVm(context, { ...vm, state: "made" });
      return rm(marker, { force: true });
    }
    if (await ownedVm(paths)) {
      await setVm(context, { ...vm, state: "creating" });
      throw new Error(`create.sh exited with ${code}. Its last lines:\n${tail.join("\n")}`);
    }
    // It stopped before changing anything, so nothing here is init's.
    await setVm(context, null);
    if (tail.some((line) => line.startsWith("Already exists:"))) throw new InitStop(`${tail.join("\n")}\n${HAND_MADE(config.name)}`);
    throw new Error(`create.sh stopped with ${code} before changing anything. Its last lines:\n${tail.join("\n")}`);
  },
  print: async ({ paths }) => [`# Create the VM. Read it first.\n${shellQuote(join(paths.vmDir, "create.sh"))}`],
};
