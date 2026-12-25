import type { Virsh } from "../jobvm/virsh.ts";
import { FILTER_MARK } from "./network-filter.ts";

// create.sh defines the VM's filter once, so a VM an earlier release made keeps the rules it had.
// This names the `-isolated` filter pinned to the VM's address when it lacks this release's mark,
// and returns null when it has it or there's no such filter.
export async function staleVmFilter(address: string, virsh: Virsh) {
  const names = (await virsh(["nwfilter-list"]))
    .split("\n")
    .map((line) => line.trim().split(/\s+/).at(-1) ?? "")
    .filter((name) => name.endsWith("-isolated"));
  for (const name of names) {
    const xml = await virsh(["nwfilter-dumpxml", name]);
    if (xml.includes(`value='${address}'`)) return xml.includes(`comment='${FILTER_MARK}'`) ? null : name;
  }
  return null;
}
