import { createHash } from "node:crypto";
import { realpath as realPathOf } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Virsh } from "./virsh.ts";

// The directory pool an install's golden copies and slot disks live in, named for the install. It
// belongs to runnerbox alone: every volume in it but its marker is the install's, and no volume
// outside it is ever deleted.
export const jobPoolName = (install: string) => `runnerbox-${install}`;
// The volume that proves `up` made the pool's directory, naming the install it's for.
export const poolMarker = (install: string) => `runnerbox-pool-${install}.marker`;
const MARKER = /^runnerbox-pool-[a-z0-9]{1,20}\.marker$/;

// The pool's UUID, made from the install's name, so a pool of that name `up` didn't define has
// another one.
export function jobPoolUuid(install: string) {
  const hex = createHash("sha256").update(`runnerbox job pool\0${install}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const target = (xml: string) => /<target>[\s\S]*?<path>([^<]+)<\/path>/.exec(xml)?.[1] ?? "";

// Makes the install's pool, in a directory beside `besidePool`'s, or finds the one it made: each
// step checks its own state, so a first setup cut short finishes next time. A pool or directory
// `up` can't prove it made is refused, with what to do.
export async function ensureJobPool(virsh: Virsh, install: string, besidePool: string, realpath: (path: string) => Promise<string> = realPathOf) {
  const name = jobPoolName(install);
  const uuid = jobPoolUuid(install);
  const besideDirectory = target(await virsh(["pool-dumpxml", besidePool]));
  const directory = join(dirname(besideDirectory), name);
  const refuse = (why: string) => new Error(`pool ${name} at ${directory} ${why}, so it isn't known to be runnerbox's. Move it away, or if it's a pool you don't need, remove it with \`virsh --connect qemu:///system pool-undefine ${name}\`.`);

  if ((await virsh(["pool-info", name]).catch(() => null)) === null) {
    await virsh(["pool-define"], `<pool type='dir'><name>${name}</name><uuid>${uuid}</uuid><target><path>${directory}</path></target></pool>`);
  }
  if ((await virsh(["pool-uuid", name])).trim() !== uuid) throw refuse("wasn't defined by runnerbox");
  const found = target(await virsh(["pool-dumpxml", name]));
  if (found !== directory) throw refuse(`keeps its volumes in ${found}`);
  const real = await realpath(directory).catch(() => null);
  if (real !== null && real === (await realpath(besideDirectory))) throw refuse(`is ${besidePool}'s own directory`);
  if (!running(await virsh(["pool-info", name]))) {
    // A directory that's already there is used as it is; only a missing one is made.
    await virsh(["pool-start", name]).catch(async () => {
      await virsh(["pool-build", name]);
      await virsh(["pool-start", name]);
    });
  }

  await virsh(["pool-refresh", name]);
  const hasMarker = await virsh(["vol-info", "--pool", name, poolMarker(install)]).then(() => true, () => false);
  const volumes = await poolVolumes(virsh, name);
  const others = volumes.filter((volume) => MARKER.test(volume) && volume !== poolMarker(install));
  if (others.length > 0) throw refuse(`is marked for another install (${others.join(", ")})`);
  if (!hasMarker) {
    if (volumes.length > 0) throw refuse(`already holds ${volumes.length} file(s) and no ${poolMarker(install)}`);
    await virsh(["vol-create-as", name, poolMarker(install), "0", "--format", "raw"]);
  }
  // Only once it's known to be ours, so a pool refused above isn't left starting with the host.
  if (!/^Autostart:\s+yes$/m.test(await virsh(["pool-info", name]))) await virsh(["pool-autostart", name]);
  return name;
}

const running = (info: string) => /^State:\s+running$/m.test(info);

// The volumes in a pool, by their exact names, spaces and all: each row of \`virsh vol-list\` is
// a name and then its path, which is the pool's directory and that name.
export async function poolVolumes(virsh: Virsh, pool: string) {
  const directory = target(await virsh(["pool-dumpxml", pool]));
  const rows = (await virsh(["vol-list", "--pool", pool])).split("\n").slice(2);
  return rows.flatMap((row) => {
    const at = row.lastIndexOf(` ${directory}/`);
    if (at < 0) return [];
    const name = row.slice(0, at).trim();
    return row.slice(at + 1).trim() === `${directory}/${name}` ? [name] : [];
  });
}
