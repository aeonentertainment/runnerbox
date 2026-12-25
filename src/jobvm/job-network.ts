import { jobFilterName, jobFilterXml } from "../vm/network-filter.ts";
import { unknownRules } from "../vm/unknown-rules.ts";
import { jobMac } from "./job-vm-xml.ts";
import type { Virsh } from "./virsh.ts";

type JobNetwork = { install: string; network: string; gateway: string; addresses: readonly string[]; blockedRanges?: readonly string[] };

// A reservation carries its install's name, because the MAC comes from the address alone and so
// can't tell two installs apart.
const reservationName = (install: string, address: string) => `${install}-job-${address.replaceAll(".", "-")}`;

// Makes sure libvirt has the job VMs' filter, as this release writes it, and a DHCP reservation for
// each of their addresses. It only adds reservations that are missing, and refuses an address some
// other machine or install already has. Two installs on one address would boot VMs that answer for
// each other.
export async function ensureJobNetwork({ install, network, gateway, addresses, blockedRanges = [] }: JobNetwork, virsh: Virsh) {
  // Every address is checked before anything changes, so a refusal leaves libvirt as it was.
  const hosts = (await virsh(["net-dumpxml", network])).match(/<host\b[^>]*>/g) ?? [];
  const missing = addresses.filter((address) => {
    const reserved = hosts.find((host) => host.includes(`ip='${address}'`));
    if (reserved && !reserved.includes(`name='${reservationName(install, address)}'`)) {
      throw new Error(`${address} is already reserved for another machine or install in network ${network}. Pick other jobVms.addresses.`);
    }
    return !reserved;
  });

  // Defined again at every start, under its own UUID, so an install an earlier release made gets
  // today's rules. libvirt applies them at once to job VMs already using it. A rule an owner added
  // by hand would be lost, so then the filter stays and nothing starts.
  const filter = jobFilterName(install);
  const current = await virsh(["nwfilter-dumpxml", filter]).catch(() => null);
  const uuid = current ? /<uuid>([0-9a-f-]+)<\/uuid>/.exec(current)?.[1] : undefined;
  const wanted = jobFilterXml(install, gateway, { blocked: blockedRanges, ...(uuid ? { uuid } : {}) });
  const unknown = current ? await unknownRules(current, wanted, `${filter}-known`, virsh) : [];
  if (unknown.length > 0) {
    throw new Error(
      `The job VMs' filter ${filter} holds rules runnerbox didn't write, which redefining it would delete: ${unknown.join(" ")} ` +
        `List any address they drop in jobVms.blockedRanges, then remove them with \`virsh nwfilter-edit ${filter}\`, and start up again. The filter was left as it is.`,
    );
  }
  await virsh(["nwfilter-define"], wanted);
  for (const address of missing) {
    await virsh(["net-update", network, "add-last", "ip-dhcp-host", `<host mac='${jobMac(address)}' name='${reservationName(install, address)}' ip='${address}'/>`, "--live", "--config"]);
  }
  return filter;
}
