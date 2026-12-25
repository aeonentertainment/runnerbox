import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeLibvirt } from "./fake-libvirt.ts";
import { jobVmMark } from "./job-vm-mark.ts";
import { runJobVm } from "./run-job-vm.ts";
import { tearDown } from "./tear-down.ts";
import type { Virsh } from "./virsh.ts";

const run = {
  domain: "box-linux-slot1",
  pool: "runnerbox-box",
  disk: "box-linux-slot1.qcow2",
  xml: (golden: string, diskPath: string) => `<domain><name>box-linux-slot1</name>${jobVmMark("box", golden)}<source file='${diskPath}'/></domain>`,
};

// A slot of install `box` over the stand-in libvirt, torn down as `up` tears one down. `failing`
// makes that one virsh command fail.
function fakes({ boots = true, failing = "" } = {}) {
  const libvirt = fakeLibvirt();
  libvirt.ownPool(["box-golden-1.qcow2"]);
  const { calls } = libvirt;
  const log: string[] = [];
  const virsh: Virsh = async (args, xml) => {
    if (args[0] === failing) throw new Error(`${failing} failed`);
    return libvirt.virsh(args, xml);
  };
  const actions = {
    virsh,
    teardown: () =>
      tearDown(virsh, { install: "box", domain: run.domain, pool: run.pool }).then(
        () => true,
        (error: unknown) => (log.push(String(error)), false),
      ),
    hold: async () => {
      calls.push("hold");
      return { volume: "box-golden-1.qcow2", release: async () => void calls.push("release") };
    },
    answers: async () => {
      if (!boots) throw new Error("connection refused");
    },
    wait: async (ms: number) => void (libvirt.world.time += ms),
    now: () => libvirt.world.time,
    log: (line: string) => void log.push(line),
  };
  return { ...libvirt, actions, log };
}

const destroyed = ["destroy box-linux-slot1", "vol-delete --pool runnerbox-box box-linux-slot1.qcow2"];

test("a slot clears, takes a copy, boots on a thin disk over it, runs its job, and clears again", async () => {
  const { actions, calls, domains } = fakes();
  const exitCode = await runJobVm(run, actions, async () => {
    calls.push("job");
    return 7;
  });
  assert.equal(exitCode, 7);
  assert.deepEqual(calls, [
    "hold",
    "vol-create-as runnerbox-box box-linux-slot1.qcow2 42949672960 --format qcow2 --backing-vol box-golden-1.qcow2 --backing-vol-format qcow2",
    "create",
    "job",
    ...destroyed,
    "release",
  ]);
  assert.ok(!domains.has(run.domain));
});

test("the VM is destroyed when the job throws, and when it never answers", async () => {
  const thrown = fakes();
  await assert.rejects(runJobVm(run, thrown.actions, async () => Promise.reject(new Error("ssh died"))), /ssh died/);
  assert.deepEqual(thrown.calls.slice(-3), [...destroyed, "release"]);

  const silent = fakes({ boots: false });
  assert.equal(await runJobVm(run, silent.actions, async () => assert.fail("the job ran")), null);
  assert.deepEqual(silent.calls.slice(-3), [...destroyed, "release"]);
  assert.match(silent.log.join("\n"), /the job VM didn't start: connection refused/);
});

test("a disk that can't be created boots nothing", async () => {
  const { actions, calls } = fakes({ failing: "vol-create-as" });
  assert.equal(await runJobVm(run, actions, async () => 0), null);
  assert.ok(!calls.includes("create"));
});

test("a VM that survives its teardown after a job keeps its disk, and its slot takes no copy and boots nothing until it's gone", async () => {
  const { actions, world, domains, calls, ours } = fakes();
  assert.equal(
    await runJobVm(run, actions, async () => {
      world.stuck.add(run.domain);
      return 0;
    }),
    0,
  );
  assert.ok(domains.has(run.domain) && ours().has(run.disk));
  calls.length = 0;
  assert.equal(await runJobVm(run, actions, async () => assert.fail("the job ran")), null);
  assert.deepEqual(calls, ["destroy box-linux-slot1"]);
  world.stuck.clear();
  assert.equal(await runJobVm(run, actions, async () => 3), 3);
});
