// Boots real job VMs from a builder that `vm render` made, and checks from inside them what the
// threat model claims: each has its own address, can't reach the host, the builder or another job
// VM, and starts without what an earlier job left behind. Before that, it starts two slots in the
// builder as a shared VM runs them, and checks they can't reach each other. Then it starts a job's
// container the way `up` does and checks the workflow hook Docker mounts in it. It also checks how
// `up` brings older filters up to date. CI runs it as root, which libvirt needs:
//   node scripts/job-vm-check.ts <ssh key file> <known_hosts file>
import { startJobVms } from "../src/jobvm/start-job-vms.ts";
import { virsh } from "../src/jobvm/virsh.ts";
import { dockerRunCommand, shellQuote } from "../src/launcher/docker-command.ts";
import { pruneSlotNetworksCommand } from "../src/launcher/docker-network.ts";
import { VmInstall } from "../src/launcher/launcher-config.ts";
import { execCommand, networkOffCommand, removeCommand, reproduceRunCommand } from "../src/reproduce/container-command.ts";
import { FILTER_MARK, jobFilterName, jobFilterXml, networkFilterXml } from "../src/vm/network-filter.ts";
import { readFromVm, runInVm, type Vm } from "../src/vm/run-in-vm.ts";
import { staleVmFilter } from "../src/vm/stale-filter.ts";
import { unknownRules } from "../src/vm/unknown-rules.ts";

const [keyFile, knownHostsFile] = process.argv.slice(2);
const GATEWAY = "192.168.122.1";
const BUILDER = "192.168.122.10";
const ADDRESSES = ["192.168.122.20", "192.168.122.21"] as const;

const config = VmInstall.assert({
  name: "check",
  scope: { repo: "owner/name" },
  tokenFile: "/unused",
  vm: { host: `ci@${BUILDER}`, keyFile, knownHostsFile },
  memoryFloor: { hostMiB: 0, vmMiB: 0 },
  jobVms: { builder: "runnerbox", pool: "default", network: "default", gateway: GATEWAY, addresses: ADDRESSES },
  runners: [
    {
      name: "vm",
      label: "check",
      slots: 2,
      image: "busybox",
      limits: { memory: "512m", memoryReservation: "256m", memorySwap: "1g", cpus: 1, pids: 512, shmSize: "64m" },
      env: {},
      allowedWorkflows: ["owner/name/.github/workflows/*@refs/heads/main"],
      vm: { cpus: 1, memoryMiB: 1536 },
    },
  ],
});
const [runner] = config.runners;
if (!config.jobVms || !runner) throw new Error("the check's own config is wrong");
// Two slots in the builder, started the way `up` starts a shared VM's slots. Each reaches the
// internet, and the second can't reach a port the first listens on, though the VM itself can.
// Busybox's shell reads the script from stdin, where the registration would go.
const slotScript = (rest: string) => `
if wget -S -T 10 -O /dev/null https://api.github.com 2>&1 | grep -q "HTTP/"; then echo "ok: the slot reaches the internet"; else echo "FAILED: the slot reaches the internet"; exit 1; fi
${rest}`;
// A job's own Docker, under sysbox, in a slot started the way `up` starts one. The containers it
// starts must use the VM's resolver, the gateway, and not a public one Docker falls back to. The
// image's entrypoint waits for a registration, so this one runs the script on stdin instead.
// The slot's first job, as root in its container, takes its copy of the resolver for itself, which
// a plain copy couldn't then overwrite, and the slot would never start again.
const innerResolver = async () => {
  const dind = { ...runner, docker: true, limits: { ...runner.limits, memory: "1536m", memorySwap: "2g", pids: 2048 } } as const;
  const command = dockerRunCommand(config.name, dind, 3, "runnerbox-base-docker").replace(/ 'runnerbox-base-docker'$/, " --entrypoint bash 'runnerbox-base-docker'");
  const took = await runInVm({ vm: config.vm, command, secret: "set -e; sudo chown root:root /etc/resolv.conf; sudo chmod 000 /etc/resolv.conf" });
  const copy = (await readFromVm({ vm: config.vm, command: "stat -c '%U %a' .runnerbox/check-vm-slot3.resolv.conf" })).trim();
  console.log(took === 0 && copy !== "ci 644" ? `ok: the first job made its copy of the resolver ${copy}` : `FAILED: the first job couldn't take its copy of the resolver (${took}, ${copy})`);
  if (took !== 0) return 1;
  return runInVm({
    vm: config.vm,
    command,
    secret: `set -e
sudo /usr/local/bin/start-docker.sh
inner="$(docker run --rm busybox grep -m 1 ^nameserver /etc/resolv.conf)"
echo "a container the job starts gets: $inner"
if [ "$inner" = "nameserver ${GATEWAY}" ]; then echo "ok: the job's containers use the VM's resolver"; else echo "FAILED: the job's containers use $inner"; exit 1; fi
docker run --rm busybox nslookup github.com >/dev/null && echo "ok: the job's containers resolve names"`,
  });
};

// A reproduce on its own network resolves names until its network is cut, and not after.
const reproduceLookups = async () => {
  const id = "0a1b2c3d";
  const lookup = () => runInVm({ vm: config.vm, command: execCommand(config.name, id, 20), secret: "nslookup github.com >/dev/null" });
  await readFromVm({ vm: config.vm, command: reproduceRunCommand(config.name, runner, id, "busybox") });
  const before = await lookup();
  await readFromVm({ vm: config.vm, command: networkOffCommand(config.name, id) });
  const after = await lookup();
  // A lookup that fails because the container died would pass for a cut network.
  const alive = await runInVm({ vm: config.vm, command: execCommand(config.name, id, 20), secret: "true" });
  await readFromVm({ vm: config.vm, command: removeCommand(config.name, id) });
  console.log(before === 0 ? "ok: a reproduce resolves names on its own network" : "FAILED: a reproduce can't resolve names");
  console.log(after !== 0 && alive === 0 ? "ok: a reproduce can't once its network is cut, and still runs" : `FAILED: after the cut, the lookup exited ${after} and \`true\` ${alive}`);
  return before === 0 && after !== 0 && alive === 0 ? 0 : 1;
};

const neighbours = async () => {
  const first = runInVm({ vm: config.vm, command: dockerRunCommand(config.name, runner, 1, "busybox"), secret: slotScript("httpd -p 8080 -h /etc && sleep 300") });
  const answering = `ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' check-vm-slot1 2>/dev/null) && curl -fsS --max-time 3 -o /dev/null "http://$ip:8080/hostname" && echo "$ip"; true`;
  let address = "";
  for (let tries = 0; tries < 60 && !address; tries++) {
    address = (await readFromVm({ vm: config.vm, command: answering })).trim();
    if (!address) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (!address) {
    console.log("FAILED: slot 1 never answered the VM");
    return 1;
  }
  console.log(`ok: the VM reaches slot 1 at ${address}`);
  const second = await runInVm({
    vm: config.vm,
    command: dockerRunCommand(config.name, runner, 2, "busybox"),
    secret: slotScript(`if wget -q -T 5 -O /dev/null http://${address}:8080/hostname; then echo "FAILED: slot 2 reached slot 1"; exit 1; fi; echo "ok: slot 2 can't reach slot 1"`),
  });
  await readFromVm({ vm: config.vm, command: "docker rm -f check-vm-slot1 >/dev/null" });
  await first;
  const resolved = [await innerResolver(), await reproduceLookups()];
  await readFromVm({ vm: config.vm, command: pruneSlotNetworksCommand(config.name) });
  const left = (await readFromVm({ vm: config.vm, command: "docker network ls -q --filter label=runnerbox.slots=check" })).trim();
  console.log(left ? "FAILED: slot networks are left after the prune" : "ok: the prune removes the slots' networks");
  return second === 0 && !left && resolved.every((code) => code === 0) ? 0 : 1;
};
const sharedVm = await neighbours();

// An install an earlier release made has a job filter without this release's rules. `up` redefines
// it under the same UUID. The builder's filter, from this release's create.sh, reads as current, and
// an older one pinned to another address is named.
const uuidOf = async (filter: string) => /<uuid>([0-9a-f-]+)<\/uuid>/.exec(await virsh(["nwfilter-dumpxml", filter]))?.[1];
const unmarked = (xml: string) => xml.replace(/ comment='[^']*'/, "");
await virsh(["nwfilter-define"], unmarked(jobFilterXml(config.name, GATEWAY)));
const oldUuid = await uuidOf(jobFilterName(config.name));
await virsh(["nwfilter-define"], unmarked(networkFilterXml({ name: "check-old", network: { name: "default", gateway: GATEWAY, address: "192.168.122.99" } })));
const filterChecks = [
  [(await staleVmFilter(BUILDER, virsh)) === null, "the builder's filter reads as current"],
  [(await staleVmFilter("192.168.122.99", virsh)) === "check-old-isolated", "an older VM filter is named"],
] as const;
await virsh(["nwfilter-undefine", "check-old-isolated"]);

const jobVms = await startJobVms(config, config.jobVms, () => false);
if (!jobVms) throw new Error("job VMs never started");
const jobFilter = await virsh(["nwfilter-dumpxml", jobFilterName(config.name)]);
// Through real libvirt: a rule an owner added is the one rule found, and nothing runnerbox wrote is.
const wanted = jobFilterXml(config.name, GATEWAY);
const reject = "  <rule action='reject' direction='out' priority='150'><tcp dstportstart='5432'/></rule>";
await virsh(["nwfilter-define"], wanted.replace(`name='${jobFilterName(config.name)}'`, "name='check-reject'").replace("</filter>", `${reject}\n</filter>`));
const found = await unknownRules(await virsh(["nwfilter-dumpxml", "check-reject"]), wanted, "check-reject-known", virsh);
await virsh(["nwfilter-undefine", "check-reject"]);
const updated = [
  ...filterChecks,
  [found.length === 1 && found[0]?.includes("action='reject'") === true, `a rule an owner added is found, and only it (${found.join(" ")})`],
  [jobFilter.includes(`comment='${FILTER_MARK}'`) && (await uuidOf(jobFilterName(config.name))) === oldUuid, "the job filter has this release's rules, under its old UUID"],
] as const;
for (const [ok, check] of updated) console.log(`${ok ? "ok" : "FAILED"}: ${check}`);

// Fails unless it runs in a VM at `own` that an earlier job never wrote to. The marker is written
// as root through Docker, the way a job that escaped its container could.
const checks = (own: string, other: string) => `
failed=0
check() { if eval "$2" >/dev/null 2>&1; then echo "ok ${own}: $1"; else echo "FAILED ${own}: $1"; failed=1; fi; }
check "has its reserved address" 'ip -4 -o addr | grep -q "inet ${own}/"'
# Any HTTP answer over verified HTTPS, a rate limit's 403 or 429 included, means the VM got
# through its filter. No answer fails after one more try. Kept in step with vm.yml.
if code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --retry 1 --retry-all-errors --retry-max-time 25 https://api.github.com); then
  echo "ok ${own}: GitHub is reachable (HTTP $code)"
else
  echo "FAILED ${own}: GitHub is reachable (curl exit $?)"; failed=1
fi
check "the gateway is blocked" '! curl -s --max-time 5 -o /dev/null http://${GATEWAY}:8080'
check "the builder is blocked" '! timeout 5 bash -c "</dev/tcp/${BUILDER}/22"'
check "the other job VM is blocked" '! timeout 5 bash -c "</dev/tcp/${other}/22"'
check "nothing is left from an earlier job" '! test -e /left-by-a-job'
check "root in a job can write to the VM's disk" 'docker run --rm -v /:/vm busybox touch /vm/left-by-a-job && test -e /left-by-a-job'
exit $failed
`;

const inVm = (vm: Vm, own: string, other: string) =>
  runInVm({ vm, command: `bash -c ${shellQuote(checks(own, other))}`, secret: "" });

// Both VMs are up before either checks that it can't reach the other.
let arrived = 0;
let bothUp = () => {};
const meeting = new Promise<void>((resolve) => (bothUp = resolve));
const together = async (vm: Vm, own: string, other: string) => {
  if (++arrived === 2) bothUp();
  await meeting;
  return inVm(vm, own, other);
};

const [first, second] = ADDRESSES;
const results = await Promise.all([
  jobVms.run(runner, 1, "busybox", (vm) => together(vm, first, second)),
  jobVms.run(runner, 2, "busybox", (vm) => together(vm, second, first)),
]);
// The same slot again. The first job's marker went with its VM, or this fails.
results.push(await jobVms.run(runner, 1, "busybox", (vm) => inVm(vm, first, second)), sharedVm);

// The real command, with busybox in place of a runner. Its shell reads stdin, where the registration
// would go, so this line runs inside the container and calls the hook as the runner would. No runner
// worker started it here, so a refused job is held, never let through, until the timeout ends it.
const hookCheck =
  'hook=$ACTIONS_RUNNER_HOOK_JOB_STARTED; ref=owner/name/.github/workflows/ci.yml; ' +
  'GITHUB_WORKFLOW_REF=$ref@refs/heads/main sh "$hook" && echo "ok: the hook lets a listed workflow run" && ' +
  'GITHUB_WORKFLOW_REF=$ref@refs/pull/7/merge timeout 10 sh "$hook" | grep -q "is held" && echo "ok: the hook refuses a pull request" && ' +
  '! touch "$hook" 2>/dev/null && echo "ok: the job can\'t change the hook"';
results.push(
  await jobVms.run(runner, 2, "busybox", (vm) =>
    runInVm({ vm, command: dockerRunCommand(config.name, runner, 2, "busybox"), secret: hookCheck }),
  ),
);

console.log(`job VM checks exited ${results.join(", ")}`);
process.exit(results.every((code) => code === 0) && updated.every(([ok]) => ok) ? 0 : 1);
