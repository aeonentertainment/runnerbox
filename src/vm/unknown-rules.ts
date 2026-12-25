import type { Virsh } from "../jobvm/virsh.ts";
import { knownFilterXml, ruleLines } from "./network-filter.ts";

// The rules in `current` that neither `wanted` nor the release before it writes: an owner's, such as
// a reject, a port or an address they added by hand, which redefining the filter would delete. The
// known rules are defined for a moment as `scratch`, so both sides are libvirt's own printing.
export async function unknownRules(current: string, wanted: string, scratch: string, virsh: Virsh) {
  await virsh(["nwfilter-undefine", scratch]).catch(() => "");
  await virsh(["nwfilter-define"], knownFilterXml(scratch, wanted));
  try {
    const known = new Set(ruleLines(await virsh(["nwfilter-dumpxml", scratch])));
    return ruleLines(current, true).filter((rule) => !known.has(rule));
  } finally {
    await virsh(["nwfilter-undefine", scratch]).catch(() => "");
  }
}
