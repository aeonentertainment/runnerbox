import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { installPaths } from "../host/install-paths.ts";
import { installedRunner } from "../host/installed-runner.ts";
import { RUNNER_RELEASE } from "../host/runner-release.ts";
import { buildInVm } from "../image/build-in-vm.ts";
import { hashContext } from "../image/context-hash.ts";
import { lastGoodTag, recordedByAny } from "../image/last-good-tag.ts";
import { createImageKeeper } from "../image/image-keeper.ts";
import { BASE_NAME, withBase } from "../image/base-images.ts";
import { registrarFor } from "../registrar/registrar-for.ts";
import { serveDemand } from "../registrar/serve-demand.ts";
import { createSharedBuilds } from "../image/shared-builds.ts";
import { withRebuildPeriod } from "../image/rebuild-period.ts";
import { parseProbe, probeCommand, type Tool } from "../image/tool-probe.ts";
import { createTurns, type InTurn } from "../jobvm/in-turn.ts";
import { startJobVms } from "../jobvm/start-job-vms.ts";
import { virsh } from "../jobvm/virsh.ts";
import type { LauncherEvent } from "../tracking/launcher-event.ts";
import { startChanges } from "../changes/start-changes.ts";
import { listenForControl } from "../control/socket.ts";
import { startReproduce } from "../reproduce/start-reproduce.ts";
import { createContainerSampler, CONTAINERS_COMMAND } from "../tracking/container-sampler.ts";
import { readThermal } from "../tracking/host-thermal.ts";
import { createRotatingLog } from "../tracking/rotating-log.ts";
import { createSampler, VM_SAMPLE_COMMAND } from "../tracking/sampler.ts";
import { stateDir } from "../tracking/state-dir.ts";
import { checkBridgeFilter } from "../vm/bridge-filter.ts";
import { readFromVm, runInVm, type Vm } from "../vm/run-in-vm.ts";
import { staleVmFilter } from "../vm/stale-filter.ts";
import { containerName, dockerRunCommand, shellQuote } from "./docker-command.ts";
import { pruneSlotNetworksCommand } from "./docker-network.ts";
import { every } from "./every.ts";
import { startRunnerDates } from "./runner-dates.ts";
import { type Bases, imagesOf, startBases } from "./start-bases.ts";
import { holdInstallLock } from "./install-lock.ts";
import { followRunnerOutput } from "./follow-runner.ts";
import { loadLauncherConfig, type MemoryFloor, type RunnerType, type VmInstall } from "./launcher-config.ts";
import { checkMemoryFloor, memAvailableMiB, vmStatAvailableMiB } from "./memory-floor.ts";
import { createMemoryLine } from "./memory-line.ts";
import { memoryMiB } from "./memory-size.ts";
import { createPool } from "./pool.ts";
import { poolSlots } from "./quiet-hours.ts";
import { removeWaiting } from "./remove-waiting.ts";
import type { RunnerRemoval } from "./runner-removal.ts";
import { runSlots } from "./run-slots.ts";
import { runWithSecret } from "./run-with-secret.ts";
import { withStderrFile } from "./stderr-file.ts";
import { jobFromRunnerLine } from "./runner-output.ts";
import { createSlotState, type RunsIn } from "./slot-state.ts";

const IMAGE_CHECK_MS = 5 * 60_000;
const IMAGE_RETRY_MS = 60_000;
const SAMPLE_MS = 60_000;
// How often a job's container is read while jobs run. One `docker stats --no-stream` took 2.0 s
// on average (at most 2.04 s) and about 0.1 s of the daemon's CPU, with four containers on Docker
// 29, so a 10 s interval would spend a fifth of its time reading.
const CONTAINER_SAMPLE_MS = 15_000;
// Often enough that a reader can tell within a minute that `up` stopped without saying so.
const HEARTBEAT_MS = 15_000;
// After a crash GitHub takes a while to see that a runner is gone, so dead ones are looked for this
// long after `up` starts.
const DEAD_RUNNERS_AFTER_MS = 5 * 60_000;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A Mac reports its memory through vm_stat, and Linux through /proc.
const hostAvailableMiB = async () =>
  process.platform === "darwin"
    ? vmStatAvailableMiB((await promisify(execFile)("vm_stat")).stdout)
    : memAvailableMiB(await readFile("/proc/meminfo", "utf8"));

// How one install runs a job: what its slots call the thing a job runs in, and the command that
// runs one job and returns its exit code. `stderr` is the file descriptor the command writes its
// stderr to, or "inherit" for `up`'s own.
type Job = {
  image: () => string;
  // Why this kind's slots can't register yet, as a base it needs not being in the VM, or null.
  waitFor?: () => Promise<string | null>;
  run: (slot: number, registration: string, image: string, stderr: number | "inherit") => Promise<number | null>;
};

type RecordEvent = (event: LauncherEvent & { runnerType?: string }) => void;

// The VM's address, from its login, which is user@address.
const vmAddress = (vm: Vm) => vm.host.slice(vm.host.indexOf("@") + 1);

export async function startRunners(configPath: string) {
  const config = await loadLauncherConfig(configPath);
  // Before anything else, since a second `up` would start by removing the first one's containers.
  await holdInstallLock(join(stateDir(), config.name, "up.lock"));
  // Each runner type's slots, mapped to the removal of the runner each has registered and not seen finish.
  const registered = config.runners.map(() => new Map<number, RunnerRemoval>());
  // What `up` did and what the machines looked like, kept locally for `report`. See docs/analytics.md.
  const events = createRotatingLog(join(stateDir(), config.name, "events.ndjson"));
  const record: RecordEvent = (event) => void events.append({ time: new Date().toISOString(), ...event });
  // Samples come from /proc on the host and the VM, so a host install has none. Job VMs aren't
  // sampled yet, so with them the VM's containers are only image builds.
  const containers = "vm" in config && !config.jobVms ? startContainerSampler(config) : null;
  if ("vm" in config) startSampler(config, containers);
  // Every runner type checks the install's floor unless it sets its own, so together they can't
  // overload the machines. A host install has no VM, so its VM floor is 0, which skips that check.
  const installFloor: MemoryFloor = { vmMiB: 0, ...config.memoryFloor };
  // What each slot is doing now, for `runnerbox serve` to show live.
  const runsIn: RunsIn = !("vm" in config) ? "host" : config.jobVms ? "job_vm" : "container";
  const slotState = createSlotState(join(stateDir(), config.name, "state.json"), config.name, config.runners.map((runner) => ({ ...runner, runsIn })), Date.now, installFloor);
  void slotState.flush();
  every(HEARTBEAT_MS, slotState.heartbeat);
  const roomForJob = (floor: MemoryFloor, starting?: string) =>
    checkMemoryFloor([
      { name: "machine", floorMiB: floor.hostMiB, availableMiB: hostAvailableMiB },
      ...("vm" in config
        ? [
            {
              name: "VM",
              floorMiB: floor.vmMiB,
              availableMiB: async () => memAvailableMiB(await readFromVm({ vm: config.vm, command: "cat /proc/meminfo" })),
            },
          ]
        : []),
    ], starting);
  const joinLine = createMemoryLine(roomForJob);
  // Each kind's registrar: the install's scope, or the kind's own org.
  const scopeOf = (runner: (typeof config.runners)[number]) => ("org" in runner && runner.org ? { org: runner.org } : config.scope);
  const registrars = config.runners.map((runner) => registrarFor({ ...config, scope: scopeOf(runner) }, stateDir()));
  const registrarAt = (index: number) => {
    const registrar = registrars[index];
    if (!registrar) throw new Error(`no registrar for runner type ${index}`);
    return registrar;
  };
  // When GitHub stops sending jobs to each kind's runner, for the app.
  startRunnerDates({ slotState, kinds: config.runners, registrarAt });
  // Shares the slots across kinds by how many jobs `runnerbox serve` sees queued for each label.
  const pool =
    "vm" in config && config.pool
      ? createPool({
          slots: poolSlots(config.pool.slots, config.pool.quietHours),
          warm: config.pool.warm ?? 1,
          kinds: config.runners,
          demand: serveDemand(stateDir(), config.runners.map((runner) => ({ name: runner.name, want: { label: runner.label, ...scopeOf(runner) } }))),
          now: () => performance.now(),
        })
      : null;

  // Slots waiting for memory, which a reproduce container yields to.
  const waitingSlots = new Set<string>();
  // Each kind's image for new containers, once ready, for a reproduce on that kind.
  const images = new Map<string, () => string>();
  const reproduce =
    "vm" in config && config.reproduce
      ? await startReproduce(
          { ...config, reproduce: config.reproduce },
          { roomForJob, installFloor, currentImage: (kind) => images.get(kind)?.() ?? null, slotsWaiting: () => waitingSlots.size },
        )
      : null;

  // Approved changes to this file's numbers, when it has `"changes": true`. Applying one drains.
  const changes =
    "vm" in config && config.changes
      ? startChanges(config, configPath, {
          busy: async () =>
            (await Promise.all(registered.map((slots, index) => (slots.size > 0 ? registrarAt(index).anyBusy([...slots.values()].map(({ runnerId }) => runnerId)) : false)))).some(Boolean),
          drain,
        })
      : null;
  // `runnerbox serve`'s way in, only when the config turns on something it can ask for.
  const control = reproduce || changes ? await listenForControl(join(stateDir(), config.name), { reproducer: reproduce?.reproducer ?? null, changes }) : null;

  // A runner still waiting for a job would otherwise take one, and stay listed until GitHub notices it's gone.
  const removeWaitingRunners = () =>
    removeWaiting(
      registered.flatMap((slots) => [...slots.values()]),
      { wait: async (ms) => void (await wait(ms)), monotonic: () => performance.now(), log: (line) => console.log(line) },
    );
  // An `up` that was killed, or whose machine lost power, never removed its runners. They can't take
  // jobs, but they'd stay listed until GitHub drops them itself.
  async function removeDeadRunners(before: number) {
    for (const [index, runner] of config.runners.entries()) {
      if (stopping) return;
      try {
        const removed = await registrarAt(index).removeDead(`${config.name}-${runner.name}`, before);
        for (const name of removed) console.log(`removed ${name}, left by an earlier run`);
      } catch (error) {
        console.log(`could not look for ${runner.name} runners left by an earlier run: ${message(error)}`);
      }
    }
  }
  const startedAt = Math.floor(Date.now() / 1000);
  void wait(DEAD_RUNNERS_AFTER_MS).then(() => removeDeadRunners(startedAt));
  // Draining: no new runners, waiting ones removed, and `up` exits once every busy job has finished,
  // for its service manager to start it again. The first signal does it, and so does an applied
  // change. A second signal exits at once, leaving busy containers to finish in the VM.
  let stopping = false;
  function drain(why: string) {
    if (stopping) return;
    stopping = true;
    void slotState.stopping();
    control?.close();
    void reproduce?.close();
    void changes?.close();
    console.log(`${why}: draining. Busy jobs finish first.`);
    void removeWaitingRunners();
  }
  // Counted apart from `stopping`, so a signal during a change's drain still drains.
  let signalled = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (signalled) process.exit(1);
      signalled = true;
      drain(signal);
      console.log("Send it again to exit now.");
    });
  }

  // Watches a runner's output for the job it takes, for the live state file.
  const jobNamesFor = (kind: string, slot: number) => (line: string) => {
    const job = jobFromRunnerLine(line);
    if (!job) return;
    slotState.job(kind, slot, job);
    pool?.started(kind, slot);
  };

  const startSlots = (
    runner: { name: string; label: string; slots: number; memoryFloor?: MemoryFloor; limits?: RunnerType["limits"] },
    index: number,
    job: Job,
  ) => {
    const floor = runner.memoryFloor ?? installFloor;
    return runSlots(
      `${config.name}-${runner.name}`,
      runner.slots,
      {
        // Checked before every registration, because a repository can be made public while this runs.
        // A VM install's filter does nothing unless the host passes bridged traffic to iptables.
        mint: async (runnerName) => {
          // A job VM's bridge, when jobs run in their own VMs; the builder's could be another.
          if ("vm" in config) await checkBridgeFilter(config.jobVms?.addresses[0] ?? vmAddress(config.vm));
          return registrarAt(index).mint(runnerName, runner.label);
        },
        ...(pool ? { pool: { admit: (slot: number) => pool.admit(runner.name, slot), leave: (slot: number) => pool.leave(runner.name, slot), surplus: (slot: number) => pool.surplus(runner.name, slot), kept: (slot: number) => pool.kept(runner.name, slot) } } : {}),
        runContainer: async (slot, registration, image) => {
          const path = join(stateDir(), config.name, "stderr", `${runner.name}-${slot}`);
          const { result: exitCode, lastLine } = await withStderrFile(path, (stderr) => job.run(slot, registration, image, stderr));
          return { exitCode, lastLine };
        },
        image: job.image,
        roomForJob: () => roomForJob(floor),
        // Registering waits in the memory line, so a kind waiting for its base waits there too.
        joinLine: () => {
          const turn = joinLine(floor);
          return { room: async () => (await job.waitFor?.()) ?? (await turn.room()), leave: turn.leave };
        },
        release: (runnerId, signal) => registrarAt(index).remove(runnerId, signal),
        every,
        wait: async (ms) => void (await wait(ms)),
        now: Date.now,
        monotonic: () => performance.now(),
        log: (line) => console.log(`${runner.name} ${line}`),
        record: (event) =>
          record({
            ...event,
            runnerType: runner.name,
            ...(event.event === "runner" && runner.limits ? { limits: { memoryMiB: memoryMiB(runner.limits.memory), cpus: runner.limits.cpus } } : {}),
          }),
        stopping: () => stopping,
        report: (slot, phase, details) => {
          // A new runner's container is starting, so its job's reads begin now.
          if (phase === "registered") containers?.start();
          if (phase === "waiting") waitingSlots.add(`${runner.name} ${slot}`);
          else waitingSlots.delete(`${runner.name} ${slot}`);
          slotState.slot(runner.name, slot, phase, details);
        },
      },
      registered[index],
    );
  };

  if ("vm" in config) {
    // With job VMs, the VM in the config only builds images, and it does one thing at a time.
    const jobVms = config.jobVms ? await startJobVms(config, config.jobVms, () => stopping) : null;
    const inBuilder: InTurn = jobVms?.inBuilder ?? ((task) => task());
    const sharedBuild = createSharedBuilds();
    // A job VM's networks go with it. The shared VM keeps each slot's, so drop those no slot uses.
    if (!config.jobVms) await readFromVm({ vm: config.vm, command: pruneSlotNetworksCommand(config.name) }).catch((error) => console.log(`could not remove unused slot networks: ${message(error)}`));
    // Without job VMs ready, as when draining began before an earlier run's were put right, no
    // kind starts.
    const kinds = config.jobVms && !jobVms ? [] : config.runners;
    // Each kind's current tag, so no kind removes a tag another still uses, and one queue in which
    // every kind adopts and removes tags in this VM.
    const currentTags = new Map<string, () => string | null>();
    const imageTurns = createTurns();
    // A VM an earlier release made keeps the filter it was made with.
    void staleVmFilter(vmAddress(config.vm), virsh).then(
      (name) => name && console.log(`The VM's network filter ${name} is older than this release's. Run \`runnerbox vm render\` again and then its update-filter.sh.`),
      (error: unknown) => console.log(`couldn't check the VM's network filter: ${message(error)}`),
    );
    const bases = await startBases({ config, kinds, inBuilder, roomForJob: () => roomForJob(installFloor, "a base image build"), record, slotState });
    await Promise.all(
      kinds.map(async (runner, index) => {
        const recordForType: RecordEvent = (event) => record({ ...event, runnerType: runner.name });
        const imageState: ImageState = {
          image: (current, building) => slotState.image(runner.name, current, building),
          built: (ok) => slotState.built(runner.name, ok),
          probed: (tag, facts) => slotState.probed(runner.name, tag, facts),
        };
        // A kind on runnerbox-base waits while it isn't in the VM, building or registering nothing.
        const waitFor = () => bases.waitFor(runner);
        const image = await keepImage(config, runner, async () => (await waitFor()) ?? (await roomForJob(installFloor, "an image build")), recordForType, () => stopping, imageState, inBuilder, sharedBuild, { currentTags, imageTurns, bases });
        // Draining before this kind's image was ever ready, so it has no slots to wait for.
        if (!image) return;
        images.set(runner.name, image.current);
        await startSlots(runner, index, {
          image: image.current,
          waitFor,
          run: async (slot, secret, tag, stderr) => {
            const command = dockerRunCommand(config.name, runner, slot, tag);
            // The job's name comes from a separate reader of the container's log, which ends with the run.
            const watched = (vm: Vm) => {
              const stop = followRunnerOutput({ vm, container: containerName(config.name, runner.name, slot), onLine: jobNamesFor(runner.name, slot) });
              return runInVm({ vm, command, secret, stderr }).finally(stop);
            };
            const exitCode = jobVms ? await jobVms.run(runner, slot, tag, watched) : await watched(config.vm);
            await image.prune();
            return exitCode;
          },
        });
      }),
    );
  } else {
    // sudo -n fails instead of asking for a password, which setup.sh's rule makes unnecessary.
    const { runJob, runnerArchive } = installPaths(config);
    const unpacked = await installedRunner(runnerArchive, { version: RUNNER_RELEASE.version, ...RUNNER_RELEASE.darwin });
    for (const kind of config.runners) slotState.installed(kind.name, [unpacked]);
    await Promise.all(
      config.runners.map((runner, index) =>
        startSlots(runner, index, { image: () => "host", run: (_slot, secret, _tag, stderr) => runWithSecret("sudo", ["-n", runJob], secret, stderr) }),
      ),
    );
  }
  // Timers for samples and images would keep the process alive after the last slot returns.
  console.log("drained");
  await slotState.flush();
  process.exit(0);
}

type SharedBuild = ReturnType<typeof createSharedBuilds>;

// One kind's image, as the live state file shows it.
type ImageState = {
  image: (current: string | null, building: string | null) => void;
  built: (ok: boolean) => void;
  probed: (tag: string, facts: { builtAt: string | null; tools: Tool[] | null }) => void;
};

// Returns the image a runner type's new containers should use, and a prune that removes old tags
// nothing uses. A build context is built before that type's slots start, then checked for changes
// every few minutes.
async function keepImage(
  config: VmInstall,
  runner: RunnerType,
  roomForJob: () => Promise<string | null>,
  record: RecordEvent,
  stopping: () => boolean,
  // Tells the live state file which tag new containers use, which one is building, and what's in it.
  state: ImageState,
  // Gives a task the VM to itself. With job VMs, a disk copy shuts it down between tasks.
  inBuilder: InTurn,
  sharedBuild: SharedBuild,
  { currentTags, imageTurns, bases }: { currentTags: Map<string, () => string | null>; imageTurns: InTurn; bases: Bases },
) {
  const { vm } = config;
  const { image } = runner;
  const onImage = state.image;
  const report = (error: unknown) => console.log(`${runner.name} image: ${message(error)}`);
  if (typeof image === "string") {
    onImage(image, null);
    // One of runnerbox's bases is used by its hashed tag, so a new base replaces waiting runners.
    const current = () => bases.tagFor(image) ?? image;
    // Another kind's context may have built this same tag, and mustn't remove it while this kind uses it.
    currentTags.set(runner.name, current);
    // A prebuilt image is probed as a built one is, and again whenever its name points at another
    // image, as when runnerbox-base is rebuilt in the VM. It's only looked at once it's there, and
    // what was found in it is forgotten once it's gone.
    let probedId = "";
    const probePrebuilt = async () => {
      const id = (await inBuilder(() => readFromVm({ vm, command: `docker image inspect -f '{{.Id}}' ${shellQuote(image)} 2>/dev/null || true` }))).trim();
      if (id === probedId) return;
      if (id === "") {
        probedId = "";
        state.probed(image, { builtAt: null, tools: null });
        return;
      }
      const output = await inBuilder(() => readFromVm({ vm, command: probeCommand(config.name, runner.name, image) }));
      probedId = id;
      state.probed(image, parseProbe(output));
    };
    const refresh = () => probePrebuilt().catch(report);
    void refresh();
    every(IMAGE_CHECK_MS, refresh);
    return { current, prune: async () => {} };
  }

  // Where each kind records the tag its new containers last used.
  const tagFile = (kind: string) => join(stateDir(), config.name, "images", `${kind}.tag`);
  const inVm = (command: string) => inBuilder(() => readFromVm({ vm, command })).then((output) => output.trim() === "yes");
  const keeper = createImageKeeper(image.name, {
    // A context on runnerbox's bases takes their hashes in, so it rebuilds on a new one.
    contextHash: async () => withBase(withRebuildPeriod(await hashContext(image.context), image.rebuildDays, Date.now()), (await imagesOf(runner)).includes(BASE_NAME) ? bases.hash() : null),
    existsInVm: (tag) => inVm(`docker image inspect ${shellQuote(tag)} >/dev/null 2>&1 && echo yes || echo no`),
    lastGood: lastGoodTag(tagFile(runner.name), image.name),
    build: async (tag) => {
      onImage(keeper.current(), tag);
      try {
        const ok = await sharedBuild(tag, () => inBuilder(() => buildInVm({ vm, context: image.context, tag, noCache: image.rebuildDays !== undefined })));
        state.built(ok);
        return ok;
      } finally {
        onImage(keeper.current(), null);
      }
    },
    remove: (tag) => inVm(`docker image rm ${shellQuote(tag)} >/dev/null 2>&1 && echo yes || echo no`),
    // Kinds whose contexts match share a tag, so one kind's old tag may be another's current one or
    // its fallback.
    inTurn: imageTurns,
    namedElsewhere: async (tag) => [...currentTags].some(([kind, current]) => kind !== runner.name && current() === tag) || (await recordedByAny(config.runners.map((other) => tagFile(other.name)), tag)),
    roomForJob,
    log: (line) => console.log(`${runner.name} ${line}`),
    record,
    now: Date.now,
  });
  currentTags.set(runner.name, keeper.current);
  // Each tag is probed once it's current, including one found already built at startup. A probe
  // that fails is tried again on the next refresh, and never holds the image back.
  let probed: string | null = null;
  const probe = async () => {
    const tag = keeper.current();
    if (!tag || tag === probed) return;
    const output = await inBuilder(() => readFromVm({ vm, command: probeCommand(config.name, runner.name, tag) }));
    probed = tag;
    state.probed(tag, parseProbe(output));
  };
  const refresh = () =>
    keeper
      .refresh()
      .catch(report)
      .then(() => onImage(keeper.current(), null))
      .then(probe)
      .catch(report);

  while (!stopping()) {
    await refresh();
    const tag = keeper.current();
    if (tag) {
      every(IMAGE_CHECK_MS, refresh);
      return { current: () => keeper.current() ?? tag, prune: () => keeper.prune().catch(report) };
    }
    await wait(IMAGE_RETRY_MS);
  }
  return null;
}

// Reads the VM's job containers every CONTAINER_SAMPLE_MS while any exist, into containers.ndjson.
function startContainerSampler(config: VmInstall) {
  const log = createRotatingLog(join(stateDir(), config.name, "containers.ndjson"));
  const names = new Set(config.runners.flatMap((runner) => Array.from({ length: runner.slots }, (_, index) => containerName(config.name, runner.name, index + 1))));
  const ours = (name: string) => names.has(name);
  const sampler = createContainerSampler({
    read: () => readFromVm({ vm: config.vm, command: CONTAINERS_COMMAND }),
    append: (sample) => log.append(sample),
    ours,
    intervalMs: CONTAINER_SAMPLE_MS,
    now: Date.now,
    wait: async (ms) => void (await wait(ms)),
  });
  return { ...sampler, ours };
}

// One sample a minute of the host, the VM and every container in it, whether or not jobs are running.
// `containers` is started again whenever a minute sample sees a job container, in case a failed
// read stopped it mid-job.
function startSampler(config: VmInstall, containers: { start: () => void; ours: (name: string) => boolean } | null) {
  const samples = createRotatingLog(join(stateDir(), config.name, "samples.ndjson"));
  const readProc = (file: string) => readFile(`/proc/${file}`, "utf8");
  const sample = createSampler({
    readHost: async () => ({
      meminfo: await readProc("meminfo"),
      loadavg: await readProc("loadavg"),
      stat: (await readProc("stat")).split("\n")[0] ?? "",
      df: await promisify(execFile)("df", ["-Pk", "/"], { timeout: 10_000 }).then(({ stdout }) => stdout, () => ""),
    }),
    readThermal: () => readThermal(),
    readVm: () => readFromVm({ vm: config.vm, command: VM_SAMPLE_COMMAND }),
    append: async (record) => {
      if (containers && record.containers?.some(({ name }) => containers.ours(name))) containers.start();
      await samples.append(record);
    },
    now: Date.now,
  });
  void sample();
  every(SAMPLE_MS, sample);
}
