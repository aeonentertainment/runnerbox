import serverPackage from "../../apps/server/package.json" with { type: "json" };
import { releaseRepository } from "../../apps/server/src/update/releaseRepository.ts";
import { imageSource } from "../init/image-source.ts";
import { shellQuote } from "../launcher/docker-command.ts";
import { loadLauncherConfig } from "../launcher/launcher-config.ts";
import { readFromVm, type Vm } from "../vm/run-in-vm.ts";
import { buildOutcome } from "./build-in-vm.ts";
import { builtByRunnerbox, IMAGE_LABEL, imagesNamed, imagesUsed, imageText, labelFor } from "./runnerbox-images.ts";

const q = shellQuote;
const labelCheck = (name: string) => `docker image inspect -f '{{index .Config.Labels "${IMAGE_LABEL}"}}' ${name}`;

// What the VM has under `name`: its label, or absent only when Docker says positively there's no
// such image. Anything else stops the command before it changes anything.
export async function labelIn(vm: Vm, name: string, read: typeof readFromVm = readFromVm) {
  const answer = (await read({ vm, command: `out=$(${labelCheck(q(name))} 2>&1) && echo "label $out" || { case "$out" in *"No such image"*) echo absent ;; *) echo "error $out" ;; esac; }` })).trim();
  if (answer === "absent") return null;
  // An image without the label prints nothing for it, which the trim leaves as a bare "label".
  const label = /^label(?: (.*))?$/.exec(answer);
  if (label) return label[1] ?? "";
  throw new Error(`Couldn't tell what ${name} in the VM is (${answer.replace(/^error /, "").slice(0, 200)}), so nothing was changed.`);
}

// `runnerbox image`: builds runnerbox's images in an install's VM, or its builder with job VMs,
// from this release's files, so its runners get the GitHub Actions runner the release pins. The
// owner runs it; it never runs on its own. Each image takes its name only once its build succeeds,
// so a failure leaves the one there working, and nothing is ever removed. An image of the name
// runnerbox didn't build is left alone unless `replace` says to build over it.
export async function buildImages({ config: path, replace, checkout }: { config: string; replace: boolean; checkout: string }) {
  const config = await loadLauncherConfig(path);
  if (!("vm" in config)) {
    throw new Error("A host install runs jobs on the Mac itself, with no image. To move its runner, run `runnerbox host render` and its setup.sh again.");
  }
  const { vm } = config;
  const version = serverPackage.version;
  const images = await imagesUsed(config.runners);
  // Every image is checked before any is built, so a refusal changes nothing.
  for (const { name } of images) {
    const label = await labelIn(vm, name);
    if (label !== null && !builtByRunnerbox(name, label) && !replace) {
      throw new Error(`${name} in the VM wasn't built by runnerbox image, so it's left as it is. Run this again with --replace to build over it; the image there now keeps running jobs until the new one is built.`);
    }
  }
  for (const { name, sub } of images) {
    console.log(`Building ${name} from runnerbox ${version} in the VM...`);
    const source = imageSource({ release: releaseRepository, version, checkout }, sub);
    const outcome = await buildOutcome({ vm, context: "git" in source ? source : source.dir, tag: name, label: labelFor(name, version) });
    if (outcome === "lost") {
      throw new Error(`The connection to the VM dropped during ${name}'s build, so it may or may not have been replaced. In the VM, \`${labelCheck(name)}\` prints ${name}@${version} once it has.`);
    }
    if (outcome === "failed") throw new Error(`${name} didn't build, so the one in the VM is unchanged. Its output is above.`);
  }
  const them = images.length === 1 ? "it" : "them";
  console.log(`Built ${images.map(({ name }) => name).join(", ")} from runnerbox ${version}. New runners start from ${them}.${config.jobVms ? ` Restart \`up\` so job VMs use ${them}: it copies the builder's disk only as it starts.` : ""}`);
  for (const line of await rebuildLines(config)) console.log(line);
  console.log("Older images stay in the VM; `docker image prune` there removes those no tag names.");
}

// A kind whose own Dockerfile starts FROM one of runnerbox's images keeps its old image until `up`
// builds it again: on its `rebuildDays` schedule, or when a file in its context changes, since
// `up` hashes the context at every check and builds the new tag before switching to it.
async function rebuildLines(config: Extract<Awaited<ReturnType<typeof loadLauncherConfig>>, { vm: unknown }>) {
  const lines: string[] = [];
  for (const kind of config.runners) {
    if (typeof kind.image === "string" || imagesNamed(await imageText(kind)).length === 0) continue;
    const when = kind.image.rebuildDays === undefined ? "doesn't rebuild on its own, since its files haven't changed" : `rebuilds on it by itself within ${kind.image.rebuildDays} days`;
    lines.push(`${kind.name} is built FROM runnerbox's image and ${when}. For sooner, change any file in ${kind.image.context}, such as a comment in its Dockerfile: \`up\` builds it within 5 minutes and switches once it's built, and running jobs keep the old one.`);
  }
  return lines;
}
