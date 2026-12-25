import { untilAnswers } from "./until-answers.ts";
import type { Virsh } from "./virsh.ts";

const BOOT_TIMEOUT_MS = 3 * 60_000;

type JobVmRun = {
  domain: string;
  // The install's own pool, which holds the slot's disk and the copy it's over.
  pool: string;
  disk: string;
  // The domain's definition, given the copy it boots over and the path libvirt put its disk at.
  xml: (golden: string, diskPath: string) => string;
};

type JobVmActions = {
  virsh: Virsh;
  // Destroys this slot's VM and disk, true once both are confirmed gone. Logs why when they aren't.
  teardown: () => Promise<boolean>;
  // The golden copy this job's disk is a thin layer over, taken only once the slot is clear.
  hold: () => Promise<{ volume: string; release: () => Promise<void> }>;
  // Resolves once the VM can run a job, and rejects while it can't yet.
  answers: () => Promise<unknown>;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  log: (message: string) => void;
};

// One slot's turn, in order: tear down what it left, take a copy, boot a VM on a thin disk over it,
// run `job`, and tear the VM and disk down whatever happened. Returns `job`'s exit code, or null
// when the VM never became usable. A slot whose last VM can't be confirmed gone takes no copy and
// boots nothing, so it stays out of use until a later teardown works.
export async function runJobVm(
  { domain, pool, disk, xml }: JobVmRun,
  { virsh, teardown, hold, answers, wait, now, log }: JobVmActions,
  job: () => Promise<number | null>,
) {
  if (!(await teardown())) return null;
  const golden = await hold().catch((error: unknown) => {
    log(`${domain}: ${message(error)}`);
    return null;
  });
  if (!golden) return null;
  try {
    try {
      const capacity = /^Capacity:\s+(\d+)/m.exec(await virsh(["vol-info", "--pool", pool, golden.volume, "--bytes"]))?.[1];
      if (!capacity) throw new Error(`couldn't read the size of ${golden.volume}`);
      await virsh(["vol-create-as", pool, disk, capacity, "--format", "qcow2", "--backing-vol", golden.volume, "--backing-vol-format", "qcow2"]);
      const diskPath = (await virsh(["vol-path", "--pool", pool, disk])).trim();
      await virsh(["create"], xml(golden.volume, diskPath));
      await untilAnswers(answers, BOOT_TIMEOUT_MS, { wait, now });
    } catch (error) {
      log(`${domain}: the job VM didn't start: ${message(error)}`);
      await teardown();
      return null;
    }
    try {
      return await job();
    } finally {
      await teardown();
    }
  } finally {
    await golden.release();
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
