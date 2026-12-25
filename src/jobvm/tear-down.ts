import { poolVolumes } from "./job-pool.ts";
import { markOf } from "./job-vm-mark.ts";
import type { Virsh } from "./virsh.ts";

// Destroys a slot's VM if it carries the install's mark, then deletes the slot's disk from the
// install's own pool, and throws unless both are confirmed gone. A domain of the slot's name without
// that mark isn't ours, so the slot won't start beside it, and the error says how to remove it.
export async function tearDown(virsh: Virsh, { install, domain, pool }: { install: string; domain: string; pool: string }) {
  if (await listed(virsh, domain)) {
    if (markOf(await virsh(["dumpxml", domain]))?.install !== install) {
      throw new Error(
        `${domain} isn't one of ${install}'s job VMs, so this slot won't start beside it. If an earlier runnerbox left it, remove it with \`virsh --connect qemu:///system destroy ${domain}\`, and only if \`virsh --connect qemu:///system dominfo ${domain}\` says "Persistent: yes", also \`virsh --connect qemu:///system undefine ${domain}\``,
      );
    }
    // Fails when the VM already stopped, so the list below decides.
    await virsh(["destroy", domain]).catch(() => {});
    if (await listed(virsh, domain)) throw new Error(`libvirt still lists ${domain} after destroying it`);
  }
  const disk = `${domain}.qcow2`;
  if ((await poolVolumes(virsh, pool)).includes(disk)) await virsh(["vol-delete", "--pool", pool, disk]);
}

export const listed = async (virsh: Virsh, domain: string) => (await domains(virsh)).includes(domain);
export const domains = async (virsh: Virsh) => (await virsh(["list", "--all", "--name"])).split("\n").map((name) => name.trim()).filter(Boolean);
