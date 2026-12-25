import { shellQuote } from "../../launcher/docker-command.ts";
import { fileExists } from "../file-exists.ts";
import type { ImageSource } from "../image-source.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { inVm, sshLine, vmLogin } from "../vm-login.ts";

const q = shellQuote;

// One shell line that builds `tag` in the VM over init's SSH login: from a git URL Docker fetches
// in the VM, or from a folder here streamed in as the build context, as `up` builds its images.
async function buildLine(context: InitContext, tag: string, source: ImageSource) {
  const vm = await vmLogin(context);
  if ("git" in source) return sshLine(vm, `docker build -t ${q(tag)} ${q(source.git)}`);
  return `set -o pipefail; tar -C ${q(source.dir)} -cf - . | ${sshLine(vm, `docker build -t ${q(tag)} -`)}`;
}

// Without a pinned host key there's no VM yet to ask.
const built = async (context: InitContext, tag: string) =>
  (await fileExists(context.paths.knownHosts)) && (await context.system.run("ssh", inVm(await vmLogin(context), `docker image inspect ${q(tag)} >/dev/null`))).code === 0;

const build = async (context: InitContext, tag: string, source: ImageSource) => {
  const { code, tail } = await context.system.stream("bash", ["-c", await buildLine(context, tag, source)]);
  if (code !== 0) throw new Error(`docker build of ${tag} exited with ${code}. Its last lines:\n${tail.join("\n")}`);
};

// runnerbox-base, which every job's container starts from.
export const baseImage: InitStep = {
  id: "base-image",
  title: "Build the runner image in the VM",
  minutes: [2, 8],
  // Not while the VM is about to be made, which comes without images.
  done: async (context, queued) => !queued.has("create-vm") && (await built(context, "runnerbox-base")),
  prepare: async () => true,
  run: (context) => build(context, "runnerbox-base", context.images.base),
  print: async (context) => [`# Build the runner image in the VM.\n${await buildLine(context, "runnerbox-base", context.images.base)}`],
};

// runnerbox-dev, when the answers ask for it.
export const devImage: InitStep = {
  id: "dev-image",
  title: "Build runnerbox-dev in the VM, if chosen",
  minutes: [5, 20],
  done: async (context, queued) => !(await context.answers()).devImage || (!queued.has("create-vm") && (await built(context, "runnerbox-dev"))),
  prepare: async () => true,
  run: (context) => build(context, "runnerbox-dev", context.images.dev),
  print: async (context) => [`# Build runnerbox-dev on it, if you want it.\n${await buildLine(context, "runnerbox-dev", context.images.dev)}`],
};
