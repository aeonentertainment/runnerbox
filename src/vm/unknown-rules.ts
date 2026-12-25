import type { Virsh } from "../jobvm/virsh.ts";
import { filterRefs, knownFilterXml, ruleLines } from "./network-filter.ts";

// The rules in `current` that neither `wanted` nor any earlier release writes: an owner's, such as a
// reject, a port, an address or a filter they refer to, which redefining the filter would delete. The
// known rules are defined for a moment as `scratch`, so both sides are libvirt's own printing; a
// filter reference compares by name alone.
export async function unknownRules(current: string, wanted: string, scratch: string, virsh: Virsh) {
  await virsh(["nwfilter-undefine", scratch]).catch(() => "");
  await virsh(["nwfilter-define"], knownFilterXml(scratch, wanted));
  try {
    const known = new Set(ruleLines(await virsh(["nwfilter-dumpxml", scratch])));
    const refs = new Set(filterRefs(wanted));
    return [...filterRefs(current).filter((ref) => !refs.has(ref)), ...ruleLines(current, true).filter((rule) => !known.has(rule))];
  } finally {
    await virsh(["nwfilter-undefine", scratch]).catch(() => "");
  }
}
