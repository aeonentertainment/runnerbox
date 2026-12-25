import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureJobNetwork } from "./job-network.ts";
import { BLOCKED_RANGES } from "../vm/network-filter.ts";
import { markOf } from "./job-vm-mark.ts";
import { jobVmXml } from "./job-vm-xml.ts";

const network = { install: "box", network: "default", gateway: "192.168.122.1", addresses: ["192.168.122.20", "192.168.122.21"] };

const UUID = "0b1b5ac3-0000-4000-8000-000000000001";

// Prints a filter as libvirt does, each rule's protocol on a line of its own.
const printed = (xml: string) => xml.replace(/^(\s*<rule [^>]*>)(<[^>]+\/>)<\/rule>$/gm, "$1\n    $2\n  </rule>");

// A stand-in libvirt that keeps the filters it's given. `changes` lists what changed, apart from the
// moment the known rules are defined to be read back.
function libvirt(hosts: string, existing?: string) {
  const changes: string[] = [];
  const filters = new Map<string, string>(existing ? [["box-job", printed(existing)]] : []);
  return {
    changes,
    filters,
    virsh: async (args: string[], stdin = "") => {
      const [command, name = ""] = args;
      if (command === "net-dumpxml") return `<network><ip><dhcp>${hosts}</dhcp></ip></network>`;
      if (command === "nwfilter-dumpxml") return filters.get(name) ?? Promise.reject(new Error("no such filter"));
      if (command === "nwfilter-undefine") return filters.delete(name) ? "" : Promise.reject(new Error("no such filter"));
      if (command === "nwfilter-define") {
        const defined = /name='([^']+)'/.exec(stdin)?.[1] ?? "";
        filters.set(defined, printed(stdin));
        if (!defined.endsWith("-known")) changes.push("nwfilter-define < xml");
        return "";
      }
      changes.push(args.join(" "));
      return "";
    },
  };
}

// A job filter as the release before this one wrote it.
const earlier = (more = "") =>
  [
    "<filter name='box-job' chain='root'>",
    `  <uuid>${UUID}</uuid>`,
    "  <filterref filter='no-mac-spoofing'/>",
    "  <rule action='drop' direction='inout' priority='-900'><mac protocolid='ipv6'/></rule>",
    "  <rule action='accept' direction='out' priority='90'><udp srcportstart='68' dstportstart='67'/></rule>",
    "  <rule action='accept' direction='in' priority='90'><udp srcportstart='67' dstportstart='68'/></rule>",
    "  <rule action='accept' direction='out' priority='100'><udp dstipaddr='192.168.122.1' dstportstart='53'/></rule>",
    "  <rule action='accept' direction='out' priority='100'><tcp dstipaddr='192.168.122.1' dstportstart='53'/></rule>",
    "  <rule action='accept' direction='in' priority='100'><tcp srcipaddr='192.168.122.1' dstportstart='22'/></rule>",
    ...BLOCKED_RANGES.map(([address, mask]) => `  <rule action='drop' direction='out' priority='200'><all dstipaddr='${address}' dstipmask='${mask}'/></rule>`),
    more,
    "  <rule action='accept' direction='out' priority='500'><all/></rule>",
    "  <rule action='drop' direction='inout' priority='1000'><all/></rule>",
    "</filter>",
  ].filter(Boolean).join("\n");

test("only the missing reservations are added, and the filter gets this release's rules", async () => {
  const { virsh, changes, filters } = libvirt("<host mac='52:54:00:a8:7a:14' name='box-job-192-168-122-20' ip='192.168.122.20'/>");
  assert.equal(await ensureJobNetwork(network, virsh), "box-job");
  assert.deepEqual(changes, [
    "nwfilter-define < xml",
    "net-update default add-last ip-dhcp-host <host mac='52:54:00:a8:7a:15' name='box-job-192-168-122-21' ip='192.168.122.21'/> --live --config",
  ]);
  assert.doesNotMatch(filters.get("box-job") ?? "", /<uuid>/);
});

test("a job filter the release before wrote is redefined under its own UUID", async () => {
  const { virsh, changes, filters } = libvirt("", earlier());
  await ensureJobNetwork(network, virsh);
  assert.equal(changes[0], "nwfilter-define < xml");
  assert.match(filters.get("box-job") ?? "", new RegExp(`^<filter name='box-job' chain='root'>\n  <uuid>${UUID}</uuid>\n`));
  assert.match(filters.get("box-job") ?? "", /comment='runnerbox [0-9a-f]{12}'/);
  assert.deepEqual([...filters.keys()], ["box-job"], "the known rules were defined only for a moment");
});

test("a rule an owner added to the job filter keeps it as it is, and is named", async () => {
  const reject = "  <rule action='reject' direction='out' priority='150'><tcp dstportstart='5432'/></rule>";
  const { virsh, changes, filters } = libvirt("", earlier(reject));
  await assert.rejects(
    ensureJobNetwork(network, virsh),
    /box-job holds rules runnerbox didn't write, which redefining it would delete: <rule action='reject' direction='out' priority='150'><tcp dstportstart='5432'\/><\/rule> List any address they drop in jobVms\.blockedRanges, then remove them with `virsh nwfilter-edit box-job`/,
  );
  assert.deepEqual(changes, []);
  assert.equal(filters.get("box-job"), printed(earlier(reject)));

  // A filter an owner refers to is theirs too.
  const ref = libvirt("", earlier("  <filterref filter='owner-extra'/>"));
  await assert.rejects(ensureJobNetwork(network, ref.virsh), /holds rules runnerbox didn't write, which redefining it would delete: <filterref filter='owner-extra'> List/);

  // An address an owner added by hand is kept once blockedRanges lists it.
  const drop = "  <rule action='drop' direction='out' priority='200'><all dstipaddr='203.0.113.7' dstipmask='32'/></rule>";
  const listed = libvirt("", earlier(drop));
  await ensureJobNetwork({ ...network, blockedRanges: ["203.0.113.7"] }, listed.virsh);
  assert.match(listed.filters.get("box-job") ?? "", /dstipaddr='203\.0\.113\.7' dstipmask='32' comment='runnerbox blockedRanges'/);
});

test("an address taken out of blockedRanges goes, since runnerbox marked it as its own", async () => {
  const first = libvirt("");
  await ensureJobNetwork({ ...network, blockedRanges: ["203.0.113.7"] }, first.virsh);
  const again = libvirt("", first.filters.get("box-job"));
  await ensureJobNetwork(network, again.virsh);
  assert.doesNotMatch(again.filters.get("box-job") ?? "", /203\.0\.113\.7/);
});

test("an address another machine or install has reserved is refused", async () => {
  for (const taken of [
    "<host mac='52:54:00:11:22:33' name='runnerbox' ip='192.168.122.21'/>",
    // Another install's job VM at this address has the same MAC, so only the name tells them apart.
    "<host mac='52:54:00:a8:7a:15' name='other-job-192-168-122-21' ip='192.168.122.21'/>",
  ]) {
    const { virsh, changes } = libvirt(taken, earlier());
    await assert.rejects(ensureJobNetwork(network, virsh), /192\.168\.122\.21 is already reserved/);
    assert.deepEqual(changes, []);
  }
});

test("a job VM's interface is filtered, with the address its reservation gives it", () => {
  const xml = jobVmXml({
    install: "box", domain: "box-linux-slot1", golden: "box-golden-1.qcow2", cpus: 4, memoryMiB: 4096, diskPath: "/pool/box-linux-slot1.qcow2",
    seedPath: "/pool/runnerbox-seed.iso", network: "default", address: "192.168.122.20", filter: "box-job",
  });
  assert.ok(xml.includes("<mac address='52:54:00:a8:7a:14'/>"));
  assert.ok(xml.includes("<filterref filter='box-job'><parameter name='IP' value='192.168.122.20'/></filterref>"));
  assert.ok(xml.includes("<on_reboot>destroy</on_reboot>"));
  assert.deepEqual(markOf(xml), { install: "box", golden: "box-golden-1.qcow2" }, "it carries its install's mark and its copy");
});
