import { createHash } from "node:crypto";
import type { VmConfig } from "./vm-config.ts";

// Private, CGNAT (which includes Tailscale) and link-local (which includes cloud metadata) ranges,
// plus multicast and broadcast, which would otherwise reach services on the host's bridge. The
// libvirt network itself sits inside a private range, so the VM can't reach the host or its LAN.
export const BLOCKED_RANGES = [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["169.254.0.0", 16],
  ["224.0.0.0", 4],
  ["255.255.255.255", 32],
] as const;

export const filterName = (vmName: string) => `${vmName}-isolated`;

const BLOCKED_MARK = "runnerbox blockedRanges";

// What any earlier release wrote and this one doesn't, since an owner may skip releases: DHCP rules
// to and from anywhere, and a final drop without a mark. A filter holding them holds no owner's rules.
const EARLIER_RULES = [
  `  <rule action='accept' direction='out' priority='90'><udp srcportstart='68' dstportstart='67'/></rule>`,
  `  <rule action='accept' direction='in' priority='90'><udp srcportstart='67' dstportstart='68'/></rule>`,
  `  <rule action='drop' direction='inout' priority='1000'><all/></rule>`,
];

type Rules = { address?: string; uuid?: string; blocked?: readonly string[] };

// The libvirt nwfilter on a VM's interface. Lower priorities match first. The explicit DHCP rules
// are needed even with allow-dhcp, or the VM gets no address in this chain order, and they reach
// only the gateway's DHCP server. The VM's address is fixed by its DHCP reservation, so the
// anti-spoofing filters can be given it: here when the filter serves one VM, or as the interface's
// own IP parameter when it serves many. The rules with `mac`, and the last, work on frames, apart
// from the IP rules: IPv4 and ARP pass on to the rules for them, and every other kind is dropped, so
// a frame such as a VLAN-tagged one can't carry IP around them. `blocked` adds a config's own
// ranges, `a.b.c.d` or `a.b.c.d/n`, and `uuid` redefines an existing filter.
function rules(name: string, gateway: string, mark: string, { address, uuid, blocked = [] }: Rules) {
  const ownAddress = address ? `<parameter name='IP' value='${address}'/>` : "";
  const own = blocked.map((range) => [range.split("/")[0] ?? range, Number(range.split("/")[1] ?? 32)] as const);
  return [
    `<filter name='${name}' chain='root'>`,
    ...(uuid ? [`  <uuid>${uuid}</uuid>`] : []),
    `  <filterref filter='no-mac-spoofing'/>`,
    `  <filterref filter='no-ip-spoofing'>${ownAddress}</filterref>`,
    `  <filterref filter='no-arp-spoofing'>${ownAddress}</filterref>`,
    `  <filterref filter='allow-arp'/>`,
    `  <filterref filter='allow-dhcp'/>`,
    `  <rule action='drop' direction='inout' priority='-900'><mac protocolid='ipv6'/></rule>`,
    `  <rule action='accept' direction='inout' priority='-650'><mac protocolid='ipv4'/></rule>`,
    `  <rule action='accept' direction='inout' priority='-500'><mac protocolid='arp'/></rule>`,
    `  <rule action='accept' direction='out' priority='90'><udp dstipaddr='${gateway}' srcportstart='68' dstportstart='67'/></rule>`,
    `  <rule action='accept' direction='out' priority='90'><udp dstipaddr='255.255.255.255' srcportstart='68' dstportstart='67'/></rule>`,
    `  <rule action='accept' direction='in' priority='90'><udp srcipaddr='${gateway}' srcportstart='67' dstportstart='68'/></rule>`,
    `  <rule action='accept' direction='out' priority='100'><udp dstipaddr='${gateway}' dstportstart='53'/></rule>`,
    `  <rule action='accept' direction='out' priority='100'><tcp dstipaddr='${gateway}' dstportstart='53'/></rule>`,
    `  <rule action='accept' direction='in' priority='100'><tcp srcipaddr='${gateway}' dstportstart='22'/></rule>`,
    ...BLOCKED_RANGES.map(([range, mask]) => `  <rule action='drop' direction='out' priority='200'><all dstipaddr='${range}' dstipmask='${mask}'/></rule>`),
    // Marked, so one taken out of the config can go.
    ...own.map(([range, mask]) => `  <rule action='drop' direction='out' priority='200'><all dstipaddr='${range}' dstipmask='${mask}' comment='${BLOCKED_MARK}'/></rule>`),
    `  <rule action='accept' direction='out' priority='500'><all/></rule>`,
    `  <rule action='drop' direction='inout' priority='1000'><all comment='${mark}'/></rule>`,
    `  <rule action='drop' direction='inout' priority='1000'/>`,
    `</filter>`,
    "",
  ].join("\n");
}

// Marks a filter with the rules this release writes: a hash of them, with stand-ins for what each
// install fills in, so `up` can tell an older filter.
export const FILTER_MARK = `runnerbox ${createHash("sha256").update(rules("NAME", "GATEWAY", "", { address: "ADDRESS" })).digest("hex").slice(0, 12)}`;

export const networkFilterXml = ({ name, network, blockedRanges = [] }: Pick<VmConfig, "name" | "network" | "blockedRanges">) =>
  rules(filterName(name), network.gateway, FILTER_MARK, { address: network.address, blocked: blockedRanges });

// One filter for every job VM of an install. Each VM's interface passes its own reserved address.
export const jobFilterName = (installName: string) => `${installName}-job`;
export const jobFilterXml = (installName: string, gateway: string, more: Omit<Rules, "address"> = {}) => rules(jobFilterName(installName), gateway, FILTER_MARK, more);

// Every rule a filter may hold that isn't an owner's: those `wanted` writes and those the release
// before wrote, as a filter called `name`. Defined, libvirt prints it as it prints a live one, so
// the two compare line for line (see src/vm/unknown-rules.ts).
export const knownFilterXml = (name: string, wanted: string) =>
  [`<filter name='${name}' chain='root'>`, ...wanted.split("\n").filter((line) => line.includes("<rule ")), ...EARLIER_RULES, "</filter>", ""].join("\n");

// Each rule in a filter as libvirt prints it, on one line, with whitespace squeezed and comments
// gone, as update-filter.sh's awk reads them too. `skipOurs` leaves out the rules runnerbox marks
// as its own, which a redefine may drop.
export function ruleLines(xml: string, skipOurs = false) {
  const rules: string[] = [];
  let inside = false;
  let rule = "";
  for (const line of xml.split("\n")) {
    if (line.includes("<rule ")) [inside, rule] = [true, ""];
    if (!inside) continue;
    rule += line;
    if (!line.includes("</rule>") && !/<rule [^>]*\/>/.test(line)) continue;
    inside = false;
    if (skipOurs && rule.includes("comment='runnerbox")) continue;
    rules.push(rule.replace(/>\s+</g, "><").replace(/\s+/g, " ").replace(/ comment='[^']*'/g, "").trim());
  }
  return rules;
}

// The filters a filter refers to, by name, as `<filterref filter='name'>`: an owner may add their own.
export const filterRefs = (xml: string) => [...new Set([...xml.matchAll(/<filterref filter='([^']+)'/g)].map(([, name]) => `<filterref filter='${name}'>`))];
