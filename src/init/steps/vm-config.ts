import { type } from "arktype";
import example from "../../../runnerbox.vm.example.json" with { type: "json" };
import { VmConfig } from "../../vm/vm-config.ts";
import { answeredFile } from "../answered-file.ts";
import { InitStop } from "../init-stop.ts";
import { updateMade } from "../made.ts";
import { ownedVm } from "../owned-vm.ts";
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

// A VM that's already made keeps its size unless it's made again, which takes its images with it.
async function rebuildForSize(context: InitContext) {
  const vm = await ownedVm(context.paths);
  if (vm?.state !== "made") return null;
  context.prompter.say(`The VM ${vm.name} was made at the old size, and a VM's size is set when it's made.`);
  const rebuild = await context.prompter.confirm("Make the VM again at the new size? The runners stop first, letting busy jobs finish, then the VM is removed and made again with its images, usually 10 to 40 minutes after the last job.", false);
  if (!rebuild) throw new InitStop(`The VM keeps its size, so init stops rather than run it at one the answers don't say. To keep it, give the old size and count again with --size and --slots; to change it, run init again and say yes to making it again.`);
  // Marked as begun, so the VM step removes it by what init recorded, then makes it again.
  await updateMade(context.paths.made, (made) => (made.vm ? { ...made, vm: { ...made.vm, state: "resizing" } } : made));
  return true;
}

// A kept edit at another size than the answers' would leave the runners' limits sized for a VM that
// isn't there, so --yes stops instead.
async function sameSize(context: InitContext, kept: unknown) {
  const now = await expectedVmConfig(context);
  const was = VmConfig(kept);
  if (!(was instanceof type.errors) && (["cpus", "memoryMiB", "diskGiB", "swapGiB"] as const).every((key) => was[key] === now[key])) return;
  throw new InitStop(`${context.paths.vmConfig} changed since init wrote it, so --yes keeps it, but the answers give the VM a new size, and the runners' limits would change without it. Run init without --yes to choose.`);
}

export const vmConfig = answeredFile({ id: "vm-config", title: "Write the VM's config", path: ({ paths }) => paths.vmConfig, expected: expectedVmConfig, mode: 0o644, beforeRewrite: rebuildForSize, keptUnderYes: sameSize });
