import type { InTurn } from "./in-turn.ts";
import { poolVolumes } from "./job-pool.ts";
import { markOf } from "./job-vm-mark.ts";
import { domains } from "./tear-down.ts";
import { untilAnswers } from "./until-answers.ts";
import type { Virsh } from "./virsh.ts";

const BUILDER_TIMEOUT_MS = 3 * 60_000;
const WAKE_RETRY_MS = 30_000;

type Builder = {
  install: string;
  // The builder's libvirt domain, the path of its disk and the pool that disk is in.
  domain: string;
  disk: string;
  diskPool: string;
  // The install's own pool, which copies go to.
  pool: string;
};

type GoldenActions = {
  virsh: Virsh;
  inTurn: InTurn;
  // The builder's Docker images, one `name:tag` per line. Fails while the builder is down.
  builderTags: () => Promise<string>;
  wait: (ms: number) => Promise<void>;
  // A monotonic clock for deadlines, and wall time for naming copies.
  now: () => number;
  wall: () => number;
  log: (message: string) => void;
  stopping: () => boolean;
};

// Keeps a golden copy of the builder's disk, in the install's own pool, for job VMs to boot from. A
// copy is taken with the builder shut down, so it's always consistent, and nothing else changes it
// afterwards: jobs write to their own thin layer on top. Jobs never run in the builder itself.
// Copies are made and deleted in the builder's turn, so neither happens while the other runs.
export function createGoldenDisk({ install, domain, disk, diskPool, pool }: Builder, actions: GoldenActions) {
  const { virsh, inTurn, builderTags, wait, now, wall, log, stopping } = actions;
  const clock = { wait, now };
  let current: { volume: string; tags: Set<string> } | null = null;
  const holds = new Map<string, number>();

  const golden = new RegExp(`^${install}-golden-\\d+\\.qcow2$`);
  const state = async () => (await virsh(["domstate", domain])).trim();
  const lacks = (tag?: string) => !current || (tag !== undefined && !current.tags.has(tag));

  async function wake() {
    if ((await state()) !== "running") await virsh(["start", domain]);
    await untilAnswers(builderTags, BUILDER_TIMEOUT_MS, clock);
  }

  // A builder left down would fail every later image build, so after a copy, good or not, it's woken
  // until it answers or `up` stops, holding the builder's turn meanwhile.
  async function wakeAfterCopy() {
    for (;;) {
      try {
        return await wake();
      } catch (error) {
        log(`golden: ${domain} didn't come back after its copy, trying again in ${WAKE_RETRY_MS / 1000} seconds: ${message(error)}`);
        if (stopping()) return;
        await wait(WAKE_RETRY_MS);
      }
    }
  }

  async function publish() {
    // A full pool only has room for a new copy once the unused ones are gone.
    await prune();
    await wake();
    const tags = new Set((await builderTags()).split("\n").filter(Boolean));
    const volume = `${install}-golden-${Math.floor(wall() / 1000)}.qcow2`;

    log(`golden: stopping ${domain} to copy its disk`);
    await virsh(["shutdown", domain]);
    try {
      await untilAnswers(async () => {
        if ((await state()) !== "shut off") throw new Error(`${domain} didn't shut down`);
      }, BUILDER_TIMEOUT_MS, clock);
      const capacity = /^Capacity:\s+(\d+)/m.exec(await virsh(["vol-info", disk, "--bytes"]))?.[1];
      if (!capacity) throw new Error(`couldn't read the size of ${disk}`);
      const definition = `<volume><name>${volume}</name><capacity unit='bytes'>${capacity}</capacity><target><format type='qcow2'/></target></volume>`;
      // Across pools, from the builder's to the install's; the definition's file goes last.
      await virsh(["vol-create-from", "--pool", pool, "--inputpool", diskPool, "--vol", disk, "--file"], definition);
    } finally {
      await wakeAfterCopy();
    }
    current = { volume, tags };
    log(`golden: new job VMs boot from ${volume}`);
    await prune();
  }

  // Deletes the copies in the install's pool that aren't current or held, and that none of its job
  // VMs was booted from. Run only in the builder's turn; if libvirt can't say, nothing goes.
  async function prune() {
    const booted = new Set<string>();
    for (const name of await domains(virsh)) {
      const mark = markOf(await virsh(["dumpxml", name]));
      if (mark?.install === install) booted.add(mark.golden);
    }
    for (const name of await poolVolumes(virsh, pool)) {
      if (!golden.test(name) || name === current?.volume || holds.has(name) || booted.has(name)) continue;
      await virsh(["vol-delete", "--pool", pool, name]).catch((error: unknown) => log(`golden: ${message(error)}`));
    }
  }
  const pruneInTurn = () => inTurn(prune).catch((error: unknown) => log(`golden: keeping old copies, since libvirt couldn't say which are in use: ${message(error)}`));

  // Returns a golden volume holding `tag`, copying the builder first when the current one doesn't.
  // An image built from a context exists only in the builder, so its tag has to be in the copy. Call
  // `release` when the job VM is gone, so the copy can be deleted once it's been replaced.
  async function hold(tag?: string) {
    if (lacks(tag)) {
      await inTurn(async () => {
        if (lacks(tag)) await publish();
      });
    }
    if (!current || lacks(tag)) throw new Error(`${tag} isn't in the builder, so no job VM can run it`);
    const { volume } = current;
    holds.set(volume, (holds.get(volume) ?? 0) + 1);
    return {
      volume,
      release: async () => {
        const left = (holds.get(volume) ?? 1) - 1;
        if (left > 0) return void holds.set(volume, left);
        holds.delete(volume);
        if (volume !== current?.volume) await pruneInTurn();
      },
    };
  }

  // Starts the builder if an earlier `up` was killed while it was down for a copy.
  return { hold, wake: () => inTurn(wake) };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
