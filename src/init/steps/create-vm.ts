import { join } from "node:path";
import { shellQuote } from "../../launcher/docker-command.ts";
import { fileExists } from "../file-exists.ts";
import { InitStop } from "../init-stop.ts";
import type { InitStep } from "../init-step.ts";
import { withLibvirt } from "../libvirt-group.ts";
import { inVm, vmLogin } from "../vm-login.ts";

// Runs create.sh, which `vm render` wrote: done once the VM lets init's key in under the host key
// it pinned.
export const createVm: InitStep = {
  id: "create-vm",
  title: "Create the VM",
  minutes: [3, 15],
  done: async (context) => (await fileExists(context.paths.knownHosts)) && (await context.system.run("ssh", inVm(await vmLogin(context), "true"))).code === 0,
  prepare: async ({ paths, prompter }) => {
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
    const how = await withLibvirt(context, shellQuote(join(context.paths.vmDir, "create.sh")));
    if ("problem" in how) throw new InitStop(how.problem);
    const [command, args] = how.run;
    const { code, tail } = await context.system.stream(command, args);
    if (code !== 0) throw new Error(`create.sh exited with ${code}. Its last lines:\n${tail.join("\n")}`);
  },
  print: async ({ paths }) => [`# Create the VM. Read it first.\n${shellQuote(join(paths.vmDir, "create.sh"))}`],
};
