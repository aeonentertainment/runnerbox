import { setTimeout as wait } from "node:timers/promises";
import { containerName } from "../launcher/docker-command.ts";
import type { RunnerType, VmInstall } from "../launcher/launcher-config.ts";
import { readFromVm, type Vm } from "../vm/run-in-vm.ts";
import { builderDisks } from "./builder-disks.ts";
import { createGoldenDisk } from "./golden-disk.ts";
import { createTurns } from "./in-turn.ts";
import { ensureJobNetwork } from "./job-network.ts";
import { jobPoolName } from "./job-pool.ts";
import { jobVmXml } from "./job-vm-xml.ts";
import { recover } from "./recover.ts";
import { runJobVm } from "./run-job-vm.ts";
import { tearDown } from "./tear-down.ts";
import { virsh } from "./virsh.ts";
import { isBaseReference } from "../image/base-images.ts";

// Sets up an install whose jobs each run in their own VM, with their disks in a pool of the
// install's own. `inBuilder` gives a task the builder to itself, and `run` takes one slot through
// its turn: teardown, copy, boot, `job`, teardown. Returns null when `up` stops before what an
// earlier run left is put right.
export async function startJobVms(config: VmInstall, jobVms: NonNullable<VmInstall["jobVms"]>, stopping: () => boolean) {
  const { name: install, vm: builder, runners } = config;
  const { network, addresses } = jobVms;
  const filter = await ensureJobNetwork({ install, ...jobVms }, virsh);
  const { disk: builderDisk, seed: seedPath } = await builderDisks(jobVms.builder, jobVms.pool, virsh);
  const inBuilder = createTurns();
  // Deadlines run on a monotonic clock, so a wall clock set back can't stretch them.
  const clock = { wait: async (ms: number) => void (await wait(ms)), now: () => performance.now(), log: console.log };
  const pool = jobPoolName(install);
  const golden = createGoldenDisk(
    { install, domain: jobVms.builder, disk: builderDisk, diskPool: jobVms.pool, pool },
    {
      virsh,
      inTurn: inBuilder,
      builderTags: () => readFromVm({ vm: builder, command: "docker image ls --format '{{.Repository}}:{{.Tag}}'" }),
      ...clock,
      wall: Date.now,
      stopping,
    },
  );
  if (!(await recover(virsh, { install, besidePool: jobVms.pool, wake: golden.wake, wait: clock.wait, stopping, log: console.log }))) return null;

  // Kinds take addresses in config order, a slot each.
  const firstAddress = runners.map((_, index) => runners.slice(0, index).reduce((sum, runner) => sum + runner.slots, 0));

  async function run(runner: RunnerType, slot: number, image: string, job: (vm: Vm) => Promise<number | null>) {
    const address = addresses[(firstAddress[runners.indexOf(runner)] ?? 0) + slot - 1];
    const size = runner.vm;
    if (!size || !address) throw new Error(`${runner.name} slot ${slot} has no VM size or address`);
    const domain = containerName(install, runner.name, slot);
    const [user, builderAddress = ""] = builder.host.split("@");
    const vm: Vm = { ...builder, host: `${user}@${address}`, hostKeyAlias: builderAddress };
    return runJobVm(
      { domain, pool, disk: `${domain}.qcow2`, xml: (copy, diskPath) => jobVmXml({ install, domain, golden: copy, ...size, diskPath, seedPath, network, address, filter }) },
      {
        virsh,
        teardown: () =>
          tearDown(virsh, { install, domain, pool }).then(
            () => true,
            (error: unknown) => (console.log(`${domain}: this slot runs nothing until it's clear: ${error instanceof Error ? error.message : error}`), false),
          ),
        // An image built in the builder, a context's or runnerbox-base's own tag, has to be in the
        // copy. Docker pulls any other.
        hold: () => golden.hold(typeof runner.image === "string" && image === runner.image && !isBaseReference(image) ? undefined : image),
        // Sysbox starts after Docker, and a job that beats it fails at once.
        answers: () => readFromVm({ vm, command: `docker info >/dev/null${runner.docker ? " && systemctl is-active --quiet sysbox" : ""}` }),
        ...clock,
      },
      () => job(vm),
    );
  }

  return { inBuilder, run };
}
