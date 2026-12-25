import type { Removal } from "../github/runner-registration.ts";
import type { LauncherEvent } from "../tracking/launcher-event.ts";
import type { SlotPhase } from "./slot-state.ts";
import type { MemoryTurn } from "./memory-line.ts";
import { removeWaiting } from "./remove-waiting.ts";
import { createRunnerRemoval, type RunnerRemoval } from "./runner-removal.ts";
import { RefusedToRegister } from "./refused-to-register.ts";

const MINT_RETRY_MS = 60_000;
const NEXT_RUNNER_MS = 5_000;
// A real job takes longer than this. A faster failure means the VM, SSH or image is broken, and
// retrying right away would mint a registration every few seconds.
const FAST_FAILURE_MS = 60_000;
const CHECK_MS = 15_000;
// A spare slot asks again this often; the pool reads demand from `serve` at most every 2 seconds.
const POOL_CHECK_MS = 1_000;

type SlotActions = {
  mint: (runnerName: string) => Promise<{ runnerId: number; jitConfig: string }>;
  // The runner's exit code, and the last meaningful line it printed to stderr.
  runContainer: (slot: number, registration: string, image: string) => Promise<{ exitCode: number | null; lastLine: string | null }>;
  // The image new containers should use.
  image: () => string;
  // Why there's no room for another job right now, or null when there is.
  roomForJob: () => Promise<string | null>;
  // The same check, taken in turn with every other slot. A slot registers only when this says so.
  joinLine: () => MemoryTurn;
  // Removes a runner that hasn't taken a job: busy when GitHub refuses, as it does mid-job, and gone
  // when GitHub no longer has it. Throws when GitHub can't say.
  release: (runnerId: number, signal?: AbortSignal) => Promise<Removal>;
  // Calls `check` every `ms` until the returned function is called.
  every: (ms: number, check: () => Promise<void>) => () => void;
  wait: (ms: number) => Promise<void>;
  // Wall time, for runner names and what's recorded, and a monotonic clock for how long things take,
  // since the wall clock can be set back.
  now: () => number;
  monotonic: () => number;
  log: (message: string) => void;
  record: (event: LauncherEvent) => void;
  // True once `up` is draining: each slot finishes its current runner, then registers no more.
  stopping: () => boolean;
  // What the slot is doing now, for the live state file. Optional, since nothing depends on it.
  report?: (slot: number, phase: SlotPhase, details?: { runner?: string; detail?: string }) => void;
  // With a pool: why the slot can't register a runner yet, or null once it has a place; giving the
  // place back; whether its idle runner should give way to a kind the full pool keeps waiting; and
  // keeping its place after all, when a runner `surplus` let go couldn't be removed.
  pool?: { admit: (slot: number) => Promise<string | null>; leave: (slot: number) => void; surplus: (slot: number) => boolean; kept: (slot: number) => void };
};

// Keeps `slots` runners waiting for jobs, each with a single-use registration minted here on the
// host. The VM never holds a credential that outlives one job. Runs until `stopping`, then resolves
// once every slot's last runner has ended.
// `registered` maps each slot to the removal of the runner it registered and hasn't seen finish,
// so shutdown can remove them through the same one.
export async function runSlots(
  installName: string,
  slots: number,
  actions: SlotActions,
  registered = new Map<number, RunnerRemoval>(),
) {
  const running = Array.from({ length: slots }, (_, index) =>
    runSlot(installName, index + 1, actions, registered),
  );
  await Promise.all(running);
}

async function runSlot(installName: string, slot: number, actions: SlotActions, registered: Map<number, RunnerRemoval>) {
  const { mint, runContainer, image, roomForJob, joinLine, release, every, wait, now, monotonic, log, record, stopping } = actions;
  const report = actions.report ?? (() => {});
  const iso = (ms: number) => new Date(ms).toISOString();

  const { pool } = actions;
  while (!stopping()) {
    if (pool) {
      let unneeded = await pool.admit(slot);
      while (unneeded && !stopping()) {
        // Not a fault, and not waiting for memory, so it reads as a quiet, stopped slot.
        report(slot, "stopped", { detail: `Spare: ${unneeded}.` });
        await wait(POOL_CHECK_MS);
        unneeded = await pool.admit(slot);
      }
      if (stopping()) {
        if (!unneeded) pool.leave(slot);
        break;
      }
    }
    // A runner takes any job it's offered, so the only time to hold a job back is before registering.
    // A slot waiting for memory still holds its place in the pool, so it gives it up as an idle
    // runner would, to quiet hours or another kind's queued job.
    const turn = joinLine();
    let waitedFor = await turn.room();
    let givenUp = false;
    if (waitedFor) {
      const waitStarted = { at: now(), mono: monotonic() };
      log(`slot ${slot}: waiting for memory: ${waitedFor}`);
      while (waitedFor && !stopping() && !(givenUp = pool?.surplus(slot) ?? false)) {
        report(slot, "waiting", { detail: waitedFor });
        await wait(CHECK_MS);
        waitedFor = await turn.room();
      }
      record({ event: "memory_wait", slot, startedAt: iso(waitStarted.at), durationMs: monotonic() - waitStarted.mono });
      if (!stopping() && !waitedFor) log(`slot ${slot}: memory is back above the floor`);
    }
    turn.leave();
    if (stopping()) {
      pool?.leave(slot);
      return report(slot, "stopped");
    }
    if (pool && (givenUp || pool.surplus(slot))) {
      log(`slot ${slot}: gave its place in the pool up before registering`);
      pool.leave(slot);
      await wait(POOL_CHECK_MS);
      continue;
    }

    const runnerName = `${installName}-${slot}-${Math.floor(now() / 1000)}`;
    report(slot, "minting", { runner: runnerName });

    let refusal = "Couldn't get a registration from GitHub.";
    const registration = await mint(runnerName).catch((error: unknown) => {
      log(`slot ${slot}: could not mint a registration: ${error instanceof Error ? error.message : error}`);
      if (error instanceof RefusedToRegister) refusal = error.message;
      return null;
    });
    if (!registration) {
      pool?.leave(slot);
      report(slot, "backoff", { detail: refusal });
      await wait(MINT_RETRY_MS);
      continue;
    }
    const removal = createRunnerRemoval(registration.runnerId, { release, monotonic });
    // A drain that began while this mint was in flight couldn't see this runner to remove it.
    if (stopping()) {
      await removeWaiting([removal], { wait, monotonic, log: (line) => log(`slot ${slot}: ${line}`) });
      pool?.leave(slot);
      return report(slot, "stopped");
    }

    registered.set(slot, removal);
    report(slot, "registered", { runner: runnerName });
    const startedAt = { at: now(), mono: monotonic() };
    // An idle runner is removed when memory drops, so the slot waits again, or when the image changes,
    // so the next job gets it. A refusal means it took a job, which a JIT runner never gives back. A
    // call that failed is tried again at a later check, when the removal says GitHub's wait is over,
    // for the same reason unless memory came back, since the pool already counts a spare runner as
    // leaving. Once `up` drains, the drain asks the same removal, and this stops.
    const startedImage = image();
    let released: false | "memory" | "image" | "surplus" = false;
    // Busy, or gone from GitHub by some other route, so there's nothing left to remove.
    let done = false;
    let removing: { reason: "memory" | "image" | "surplus"; why: string } | null = null;
    // False once this registration's runner has ended, so a check still waiting on memory or GitHub
    // then can't touch the pool's state for the slot's next runner.
    let watching = true;
    const reasonToRemove = async () => {
      const newImage = image() === startedImage ? null : image();
      if (newImage) return { reason: "image" as const, why: `new containers use ${newImage}` };
      const short = await roomForJob();
      if (short) return { reason: "memory" as const, why: short };
      if (!watching) return null;
      return pool?.surplus(slot) ? { reason: "surplus" as const, why: "another kind needs its place in the pool" } : null;
    };
    const stopChecks = every(CHECK_MS, async () => {
      if (done || released || stopping()) return;
      if (removing?.reason === "memory" && !(await roomForJob())) removing = null;
      if (!watching) return;
      removing ??= await reasonToRemove();
      if (!removing || !watching) return;
      const removed = await removal.attempt();
      if (!watching) return;
      if (typeof removed === "object") {
        if (removed.sent) log(`slot ${slot}: couldn't remove ${runnerName}: ${removed.failed}`);
        // Still here for now, so its place isn't freeing; the pool is asked again at the next check.
        if (removing.reason === "surplus") {
          pool?.kept(slot);
          removing = null;
        }
        return;
      }
      if (removed !== "removed") {
        // Still here, or gone without this slot removing it, so its place isn't freeing.
        if (removing.reason === "surplus") pool?.kept(slot);
        done = true;
        if (removed === "busy") report(slot, "busy", { runner: runnerName });
        else log(`slot ${slot}: GitHub no longer has ${runnerName}`);
        return;
      }
      released = removing.reason;
      log(`slot ${slot}: removed idle ${runnerName}: ${removing.why}`);
    });
    const stopWatching = () => {
      watching = false;
      stopChecks();
    };
    const { exitCode, lastLine } = await runContainer(slot, registration.jitConfig, startedImage);
    stopWatching();
    // A runner that finished its job is already gone, so this usually finds it gone. One that exited
    // without finishing, as when GitHub hands it a job just as that job is cancelled, would
    // otherwise stay listed as offline.
    if (!released) await removal.attempt();
    registered.delete(slot);
    pool?.leave(slot);
    // A released runner exits fast on purpose, so that isn't a broken VM.
    const ranMs = monotonic() - startedAt.mono;
    const brokenFast = !released && exitCode !== 0 && ranMs < FAST_FAILURE_MS;
    // Kept only then, so the app can say why the runner never took a job.
    const why = brokenFast && lastLine ? { lastLine } : {};
    record({ event: "runner", slot, runner: runnerName, startedAt: iso(startedAt.at), durationMs: ranMs, exitCode, released, image: startedImage, ...why });
    log(`slot ${slot}: ${runnerName} finished (${exitCode})`);
    if (stopping()) return report(slot, "stopped");
    report(slot, "backoff", { detail: brokenFast ? `the last runner exited ${exitCode} within a minute` : "Starting the next runner." });
    await wait(brokenFast ? MINT_RETRY_MS : NEXT_RUNNER_MS);
  }
  report(slot, "stopped");
}
