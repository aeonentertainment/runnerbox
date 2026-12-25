import { ensureJobPool, poolMarker, poolVolumes } from "./job-pool.ts";
import { markOf } from "./job-vm-mark.ts";
import { domains } from "./tear-down.ts";
import type { Virsh } from "./virsh.ts";

const RETRY_MS = 30_000;

type Recovery = {
  install: string;
  // The configured pool, beside whose directory the install's own pool goes.
  besidePool: string;
  // Starts the builder if it's down and waits for it to answer.
  wake: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
  stopping: () => boolean;
  log: (line: string) => void;
  // Resolves symlinks, so the pool's directory can't turn out to be another pool's.
  realpath?: (path: string) => Promise<string>;
};

// Puts right what an earlier `up` left, before the builder copies or any slot starts: the install's
// own pool exists, every domain with its mark is destroyed, every volume in its pool but the marker
// is deleted, since none is current yet, and the builder answers. A step that fails is logged with libvirt's
// own words and tried again after a pause, until it works or `up` stops. Returns the pool, or null
// when `up` stopped first.
export async function recover(virsh: Virsh, { install, besidePool, wake, wait, stopping, log, realpath }: Recovery) {
  while (!stopping()) {
    try {
      const pool = await ensureJobPool(virsh, install, besidePool, realpath);
      const ours = async () => {
        const found: string[] = [];
        for (const name of await domains(virsh)) if (markOf(await virsh(["dumpxml", name]))?.install === install) found.push(name);
        return found;
      };
      for (const name of await ours()) await virsh(["destroy", name]).catch(() => {});
      const left = await ours();
      if (left.length > 0) throw new Error(`libvirt still lists ${left.join(", ")} after destroying them. Check \`virsh --connect qemu:///system domstate ${left[0]}\``);
      for (const volume of await poolVolumes(virsh, pool)) if (volume !== poolMarker(install)) await virsh(["vol-delete", "--pool", pool, volume]);
      await wake();
      return pool;
    } catch (error) {
      log(`jobVms: recovering what an earlier run left failed, trying again in ${RETRY_MS / 1000} seconds: ${error instanceof Error ? error.message : error}`);
      await wait(RETRY_MS);
    }
  }
  return null;
}
