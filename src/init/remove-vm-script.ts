import { shellQuote } from "../launcher/docker-command.ts";
import { macAddress } from "../vm/create-script.ts";
import { filterName } from "../vm/network-filter.ts";
import type { VmConfig } from "../vm/vm-config.ts";

// Removes what create.sh made, in docs/linux-runners.md's rebuilding order: the VM, its two
// volumes, its filter, then its address's reservation. Each only if it's there, so it can run again.
export function removeVmScript({ name, pool, network }: VmConfig) {
  const q = shellQuote;
  const reservation = `<host mac='${macAddress(name)}' name='${name}' ip='${network.address}'/>`;
  return `set -euo pipefail
export LIBVIRT_DEFAULT_URI=qemu:///system
if virsh dominfo ${q(name)} >/dev/null 2>&1; then
  virsh domstate ${q(name)} | grep '^shut off' >/dev/null || virsh destroy ${q(name)}
  virsh undefine ${q(name)}
fi
for volume in ${q(`${name}.qcow2`)} ${q(`${name}-seed.iso`)}; do
  if virsh vol-info "$volume" --pool ${q(pool)} >/dev/null 2>&1; then virsh vol-delete "$volume" --pool ${q(pool)}; fi
done
if virsh nwfilter-dumpxml ${q(filterName(name))} >/dev/null 2>&1; then virsh nwfilter-undefine ${q(filterName(name))}; fi
if virsh net-dumpxml ${q(network.name)} | grep -F ${q(`mac='${macAddress(name)}'`)} >/dev/null; then
  virsh net-update ${q(network.name)} delete ip-dhcp-host ${q(reservation)} --live --config
fi
`;
}
