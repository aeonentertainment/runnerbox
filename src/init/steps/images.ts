import { shellQuote } from "../../launcher/docker-command.ts";
import { loadLauncherConfig } from "../../launcher/launcher-config.ts";
import { labelIn } from "../../image/image-command.ts";
import { builtByRunnerbox, imagesUsed } from "../../image/runnerbox-images.ts";
import type { readFromVm } from "../../vm/run-in-vm.ts";
import { fileExists } from "../file-exists.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { inVm, vmLogin } from "../vm-login.ts";

// Whether every one of runnerbox's images the runners' config uses is in the VM, built by runnerbox,
// as `runnerbox image` checks it, asked over init's own SSH login.
async function built(context: InitContext) {
  const { paths, system } = context;
  if (!(await fileExists(paths.knownHosts))) return false;
  const vm = await vmLogin(context);
  const read: typeof readFromVm = async ({ command }) => (await system.run("ssh", inVm(vm, command))).stdout;
  const config = await loadLauncherConfig(paths.runnerConfig);
  if (!("vm" in config)) return false;
  for (const { name } of await imagesUsed(config.runners)) {
    const label = await labelIn(vm, name, read).catch(() => null);
    if (label === null || !builtByRunnerbox(name, label)) return false;
  }
  return true;
}

// runnerbox's images the runners use, runnerbox-base and runnerbox-dev if chosen, built the way
// `runnerbox image` builds them: from this release, labelled with it.
export const images: InitStep = {
  id: "images",
  title: "Build runnerbox's images in the VM",
  minutes: [2, 28],
  // Not while the VM is about to be made, which comes without images.
  done: async (context, queued) => !queued.has("create-vm") && (await built(context)),
  prepare: async () => true,
  run: async ({ system, paths, self }) => {
    // Its refusal to build over an image it didn't build names its own --replace, which init lacks.
    await system.buildImages(paths.runnerConfig).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("--replace")) throw error;
      throw new Error(`${message.split(" Run this again")[0]} To build over it, run ${[self.node, self.file, "image", "--config", paths.runnerConfig, "--replace"].map(shellQuote).join(" ")}, then init again.`);
    });
  },
  print: async ({ self, paths }) => [`# Build runnerbox's images in the VM.\n${[self.node, self.file, "image", "--config", paths.runnerConfig].map(shellQuote).join(" ")}`],
};
