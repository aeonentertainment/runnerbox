import { jobStartedHook } from "../host/job-started-hook.ts";
import { slotNetworkCommand } from "./docker-network.ts";
import type { RunnerType } from "./launcher-config.ts";
import { isBaseReference } from "../image/base-images.ts";

export function shellQuote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

// The name includes the install's and runner type's names, because the command below removes any
// container with this name. A shared name would let one install kill another's running job.
export const containerName = (installName: string, runnerType: string, slot: number) =>
  `${installName}-${runnerType}-slot${slot}`;

const HOOK_IN_CONTAINER = "/runnerbox/job-started.sh";

// The runtime, resource limits and env every container of this kind gets: a job's, and a
// reproduce's (src/reproduce), so the two are contained the same way.
export function containerFlags(runner: RunnerType) {
  const { limits, env, docker = false } = runner;
  return [
    // Sysbox maps the container's root to an unprivileged user on the VM, so an inner Docker
    // daemon needs no --privileged.
    ...(docker ? ["--runtime=sysbox-runc"] : []),
    `--memory ${shellQuote(limits.memory)}`,
    `--memory-reservation ${shellQuote(limits.memoryReservation)}`,
    `--memory-swap ${shellQuote(limits.memorySwap)}`,
    `--cpus ${limits.cpus}`,
    `--pids-limit ${limits.pids}`,
    `--shm-size ${shellQuote(limits.shmSize)}`,
    ...Object.entries(env).map(([key, value]) => `-e ${shellQuote(`${key}=${value}`)}`),
  ];
}

const VM_RESOLVER = "/run/systemd/resolve/resolv.conf";

// A kind with Docker gets its own copy of the VM's resolver, which its job may change, as a VPN step
// does. On a network of its own the container's resolver would be Docker's 127.0.0.11, which the
// job's own daemon can't pass on, so its containers would get 8.8.8.8 (nestybox/sysbox#1063).
// `make` is shell ending in `&& `. On a VM without the file it stops there and says so. `cp -f`,
// because a job's root, through sysbox, can give its copy an owner and mode the VM user can't write.
export function resolverCopy(container: string) {
  const copy = `.runnerbox/${container}.resolv.conf`;
  return {
    make: `mkdir -p .runnerbox && { [ -f ${VM_RESOLVER} ] || { echo "runnerbox: this VM has no ${VM_RESOLVER}, which a kind with Docker needs." >&2; exit 1; }; } && cp -f ${VM_RESOLVER} ${shellQuote(copy)} && `,
    mount: `-v "$HOME/${copy}:/etc/resolv.conf"`,
  };
}

// The command the VM runs for one slot. It clears whatever the slot left behind, which also kills
// a job still running there, then becomes the container's client, on the slot's own network.
// Ending SSH doesn't stop a running container, so this removal is what ends it.
// `image` is the tag to run. One built from a context is only ever local, so it's never pulled: a
// missing tag fails at once instead of fetching whatever a registry has under that name.
export function dockerRunCommand(installName: string, runner: RunnerType, slot: number, image: string) {
  const { name, image: source, allowedWorkflows } = runner;
  const slotName = containerName(installName, name, slot);
  const container = shellQuote(slotName);
  const resolver = runner.docker ? resolverCopy(slotName) : null;
  // Written in the VM user's home and mounted read-only. If it can't be written, no container starts.
  const hook = `.runnerbox/${containerName(installName, name, slot)}.job-started.sh`;
  const writeHook = allowedWorkflows
    ? `mkdir -p .runnerbox && printf %s ${shellQuote(jobStartedHook(allowedWorkflows))} > ${shellQuote(hook)} && `
    : "";
  return [
    `docker rm -f ${container} >/dev/null 2>&1; ${slotNetworkCommand(installName, slotName)} && ${resolver?.make ?? ""}${writeHook}exec docker run --rm -i --name ${container} --network ${container}`,
    ...containerFlags(runner),
    ...(resolver ? [resolver.mount] : []),
    // After `env`, so the kind's own variables can't point the runner at another hook.
    ...(allowedWorkflows
      ? [`-e ACTIONS_RUNNER_HOOK_JOB_STARTED=${HOOK_IN_CONTAINER} -v "$HOME/${hook}:${HOOK_IN_CONTAINER}:ro"`]
      : []),
    // An image built in the VM, a context's or runnerbox-base, is never pulled.
    ...(typeof source === "string" && image === source && !isBaseReference(image) ? [] : ["--pull never"]),
    shellQuote(image),
  ].join(" ");
}
