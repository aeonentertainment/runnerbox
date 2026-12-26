import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RefusedToRegister } from "../launcher/refused-to-register.ts";
import { checkBridgeFilter } from "./bridge-filter.ts";
import { filterName, knownFilterXml, networkFilterXml, ruleLines } from "./network-filter.ts";
import { staleVmFilter } from "./stale-filter.ts";
import { updateFilterScript } from "./update-filter-script.ts";
import { VmConfig } from "./vm-config.ts";

const config = VmConfig.assert(JSON.parse(await readFile(new URL("../../runnerbox.vm.example.json", import.meta.url), "utf8")));
const UUID = "0b1b5ac3-0000-4000-8000-000000000002";
const address = config.network.address;

test("up registers only while the host passes bridged traffic to iptables, on every bridge or the VM's", async () => {
  // A stand-in host: what each file holds, and the bridge the VM's address is routed on.
  const look = (files: Record<string, string>) => ({
    read: async (path: string) => files[path] ?? Promise.reject(new Error("ENOENT")),
    route: async () => `${address} dev virbr0 src 192.168.122.1 uid 1000 \\    cache`,
  });
  const all = "/proc/sys/net/bridge/bridge-nf-call-iptables";
  const own = "/sys/class/net/virbr0/bridge/nf_call_iptables";
  await checkBridgeFilter(address, look({ [all]: "1\n" }));
  await checkBridgeFilter(address, look({ [all]: "0\n", [own]: "1\n" }));
  await assert.rejects(checkBridgeFilter(address, look({ [all]: "0\n", [own]: "0\n" })), (error) =>
    error instanceof RefusedToRegister && error.message === "The VM's firewall blocks nothing: bridged traffic on virbr0 skips iptables. Run: runnerbox setup fix vm-tools");
  // The bridge's own setting does nothing without the module.
  await assert.rejects(checkBridgeFilter(address, look({ [own]: "1\n" })), /^Error: The VM's firewall blocks nothing: br_netfilter isn't loaded\./);
});

test("a VM filter without this release's mark is named, found by the address it pins", async () => {
  const current = networkFilterXml(config);
  const filters = (vmFilter: string): ((args: string[]) => Promise<string>) => async ([command, name]) => {
    if (command === "nwfilter-list") return ` UUID   Name\n------------\n ${UUID}   allow-arp\n ${UUID}   other-isolated\n ${UUID}   ${filterName(config.name)}\n`;
    if (name === "other-isolated") return "<filter name='other-isolated'><parameter name='IP' value='192.168.122.99'/></filter>";
    return vmFilter;
  };
  assert.equal(await staleVmFilter(address, filters(current)), null);
  assert.equal(await staleVmFilter(address, filters(current.replace(/ comment='[^']*'/, ""))), filterName(config.name));
  assert.equal(await staleVmFilter("192.168.122.50", filters(current)), null);
});

test("update-filter.sh redefines the VM's filter from filter.xml under its UUID, and stops on a rule an owner added", async () => {
  const dir = await mkdtemp(join(tmpdir(), "runnerbox-filter-"));
  await writeFile(join(dir, "filter.xml"), networkFilterXml(config));
  await writeFile(join(dir, "known.xml"), knownFilterXml(`${filterName(config.name)}-known`, networkFilterXml(config)));
  await writeFile(join(dir, "update-filter.sh"), updateFilterScript(config));
  // A stand-in virsh. The VM's filter is $CURRENT, printed as libvirt prints it; another it keeps in
  // a folder as it was given. Defining the VM's filter shows what it was given.
  await mkdir(join(dir, "store"));
  await writeFile(
    join(dir, "virsh"),
    `#!/bin/bash
case "$1" in
  nwfilter-dumpxml) if [ "$2" = "$HAVE" ]; then printf '%s\\n' "$CURRENT"; elif [ -n "\${FAIL_READ:-}" ] && [ -f "${dir}/store/$2" ]; then exit 1; elif [ -n "\${SLOW_READ:-}" ] && [ -f "${dir}/store/$2" ]; then touch "${dir}/reading"; sleep 10; else cat "${dir}/store/$2"; fi ;;
  nwfilter-define) name="$(sed -n "s/^<filter name='\\([^']*\\)'.*/\\1/p" "$2")"; if [ "$name" = "$HAVE" ]; then cat "$2"; else cp "$2" "${dir}/store/$name"; fi ;;
  nwfilter-undefine) rm -f "${dir}/store/$2" ;;
  *) exit 1 ;;
esac
`,
  );
  await chmod(join(dir, "virsh"), 0o755);
  const multiline = (rules: string[]) => [`<filter name='runnerbox-isolated' chain='root'>`, `  <uuid>${UUID}</uuid>`, ...rules.map((rule) => rule.replace(/^(\s*<rule [^>]*>)(<[^>]+\/>)<\/rule>$/, "$1\n    $2\n  </rule>")), "</filter>"].join("\n");
  // The release before's wide DHCP rule, and a range blockedRanges once listed, are known.
  const earlier = [
    "  <rule action='accept' direction='out' priority='90'><udp srcportstart='68' dstportstart='67'/></rule>",
    "  <rule action='drop' direction='out' priority='200'><all dstipaddr='198.51.100.9' dstipmask='32' comment='runnerbox blockedRanges'/></rule>",
  ];
  const run = (have: string, current: string, failRead = false) =>
    spawnSync("bash", [join(dir, "update-filter.sh")], { encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin`, HAVE: have, CURRENT: current, ...(failRead ? { FAIL_READ: "1" } : {}) } });
  // Someone's own filter that happens to have the name the known rules once used.
  const theirs = "<filter name='runnerbox-isolated-known' chain='root'><!-- someone's own --></filter>\n";
  await writeFile(join(dir, "store", "runnerbox-isolated-known"), theirs);
  const left = async () => ({ theirs: await readFile(join(dir, "store", "runnerbox-isolated-known"), "utf8"), filters: await readdir(join(dir, "store")) });

  const updated = run(filterName(config.name), multiline(earlier));
  assert.equal(updated.status, 0, updated.stderr);

  // As on Ubuntu's uutils coreutils: sort orders by bytes whatever the locale, while comm checks
  // the order by the locale's collation, so outside C they disagree. Here that collation is simply
  // reversed, so they always do.
  const uutils = join(dir, "uutils");
  await mkdir(uutils);
  await writeFile(join(uutils, "sort"), '#!/bin/bash\nLC_ALL=C exec /usr/bin/sort "$@"\n');
  await writeFile(
    join(uutils, "comm"),
    `#!/bin/bash
locale="\${LC_ALL:-\${LC_COLLATE:-\${LANG:-C}}}"
[ -z "\${COMM_BROKEN:-}" ] || { echo "comm: file 2 is not in sorted order" >&2; exit 1; }
args=("$@"); files=("\${args[@]: -2}"); opts=("\${args[@]:0:\${#args[@]}-2}")
one="$(mktemp)"; two="$(mktemp)"; cat "\${files[0]}" > "$one"; cat "\${files[1]}" > "$two"
if [ "$locale" != C ] && [ "$locale" != POSIX ]; then
  /usr/bin/sort -c -r "$one" 2>/dev/null || { echo "comm: file 1 is not in sorted order" >&2; exit 1; }
  /usr/bin/sort -c -r "$two" 2>/dev/null || { echo "comm: file 2 is not in sorted order" >&2; exit 1; }
fi
LC_ALL=C exec /usr/bin/comm "\${opts[@]}" "$one" "$two"
`,
  );
  await chmod(join(uutils, "sort"), 0o755);
  await chmod(join(uutils, "comm"), 0o755);
  const inEnglish = spawnSync("bash", [join(dir, "update-filter.sh")], { encoding: "utf8", env: { PATH: `${uutils}:${dir}:/usr/bin:/bin`, LANG: "en_US.UTF-8", HAVE: filterName(config.name), CURRENT: multiline(earlier) } });
  assert.equal(inEnglish.status, 0, inEnglish.stderr);
  assert.equal(inEnglish.stdout, updated.stdout, "the same update, whatever the owner's language");
  // A comparison that fails anyway says what happened and what to do, not comm's own words.
  const broken = spawnSync("bash", [join(dir, "update-filter.sh")], { encoding: "utf8", env: { PATH: `${uutils}:${dir}:/usr/bin:/bin`, COMM_BROKEN: "1", HAVE: filterName(config.name), CURRENT: multiline(earlier) } });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /^Couldn't compare runnerbox-isolated's rules with filter\.xml's: sort and comm here disagree on their order\. runnerbox-isolated was left as it is\./);
  assert.doesNotMatch(broken.stderr, /^comm:/m);
  const [first, ...rest] = networkFilterXml(config).split("\n");
  assert.equal(updated.stdout, [first, `  <uuid>${UUID}</uuid>`, ...rest].join("\n") + `${filterName(config.name)} has the rules in filter.xml. The VM uses them now.\n`);

  const reject = "  <rule action='reject' direction='out' priority='150'><tcp dstportstart='5432'/></rule>";
  const handAdded = run(filterName(config.name), multiline([...earlier, reject]));
  assert.equal(handAdded.status, 1);
  assert.equal(
    handAdded.stderr,
    "runnerbox-isolated holds rules runnerbox didn't write, which this would delete:\n<rule action='reject' direction='out' priority='150'><tcp dstportstart='5432'/></rule>\n" +
      "List any address they drop in blockedRanges in the VM's config and render again, then remove them with virsh nwfilter-edit runnerbox-isolated, and run this again. runnerbox-isolated was left as it is.\n",
  );
  assert.equal(handAdded.stdout, "");

  // A filter an owner refers to is theirs too, and goes first.
  const referred = run(filterName(config.name), multiline(earlier).replace("</filter>", "  <filterref filter='owner-extra'/>\n</filter>"));
  assert.equal(referred.status, 1);
  assert.match(referred.stderr, /would delete:\n<filterref filter='owner-extra'>\nList any address/);

  // The known rules are read under a name of the run's own, removed again whatever happens, so a
  // filter of any other name is never touched.
  assert.deepEqual(await left(), { theirs, filters: ["runnerbox-isolated-known"] });
  const unread = run(filterName(config.name), multiline(earlier), true);
  assert.equal(unread.status, 1);
  assert.match(unread.stderr, /Couldn't read back the known rules/);
  assert.deepEqual(await left(), { theirs, filters: ["runnerbox-isolated-known"] }, "a failed run leaves nothing of its own behind");

  // Interrupted while it reads the known rules back, as by Ctrl-C.
  const interrupted = spawn("bash", [join(dir, "update-filter.sh")], { detached: true, env: { PATH: `${dir}:/usr/bin:/bin`, HAVE: filterName(config.name), CURRENT: multiline(earlier), SLOW_READ: "1" } });
  const ended = new Promise((resolve) => interrupted.on("exit", resolve));
  for (let tries = 0; !(await readdir(dir)).includes("reading") && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  // Ctrl-C reaches the whole process group, virsh included.
  process.kill(-(interrupted.pid ?? 0), "SIGINT");
  await ended;
  assert.deepEqual(await left(), { theirs, filters: ["runnerbox-isolated-known"] }, "an interrupted run leaves nothing of its own behind");

  const missing = run("other-isolated", "");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /There's no filter runnerbox-isolated to update/);
});

test("update-filter.sh and up read a filter's rules the same way", async () => {
  const dump = "<filter name='x' chain='root'>\n  <rule action='drop' direction='out' priority='200'>\n    <all dstipaddr='10.0.0.0' dstipmask='8' comment='a note'/>\n  </rule>\n  <rule action='drop' direction='inout' priority='1000'/>\n  <rule action='accept' direction='out' priority='500'><all/></rule>\n</filter>\n";
  const script = updateFilterScript(config);
  const rules = script.slice(script.indexOf("rules() {"), script.indexOf("\n}\n", script.indexOf("rules() {")) + 3);
  const shell = spawnSync("bash", ["-c", `${rules}\nrules 0`], { input: dump, encoding: "utf8" });
  assert.deepEqual(shell.stdout.trim().split("\n").sort(), [...ruleLines(dump)].sort());
});