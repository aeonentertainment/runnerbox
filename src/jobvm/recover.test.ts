import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeLibvirt } from "./fake-libvirt.ts";
import { jobPoolUuid } from "./job-pool.ts";
import { jobVmMark } from "./job-vm-mark.ts";
import { recover } from "./recover.ts";
import type { Virsh } from "./virsh.ts";

// What an earlier run left: the install's pool with two slots' disks and a copy, both slots' VMs
// marked, and the owner's own volumes and domains, including one with a slot's name.
function afterACrash() {
  const libvirt = fakeLibvirt();
  libvirt.ownPool(["box-golden-5.qcow2", "box-linux-slot1.qcow2", "box-linux-slot2.qcow2", "left by hand.qcow2"]);
  for (const slot of [1, 2]) libvirt.leave(`box-linux-slot${slot}`, [`/runnerbox-box/box-linux-slot${slot}.qcow2`], jobVmMark("box", "box-golden-5.qcow2"));
  for (const volume of ["box-golden-4.qcow2", "box-linux-slot3.qcow2", "my disk.qcow2"]) libvirt.dirs.get("/pool")?.add(volume);
  libvirt.leave("box-linux-slot3", ["/pool/box-linux-slot3.qcow2"]);
  libvirt.leave("boxteam-linux-slot1", ["/pool/x.qcow2"], jobVmMark("boxteam", "boxteam-golden-1.qcow2"));
  return libvirt;
}

// Recovery's settings for install `box`, with no symlinks, stopping after `stopAfter` pauses.
const options = (_virsh: Virsh, lines: string[], { stopAfter = Number.POSITIVE_INFINITY, wake = async () => {} } = {}) => {
  let waits = 0;
  return { install: "box", besidePool: "default", wake, wait: async () => void waits++, stopping: () => waits >= stopAfter, log: (line: string) => void lines.push(line), realpath: async (path: string) => path };
};

test("after a crash, every marked VM, of any slot, and everything in the install's pool goes, and nothing else", async () => {
  const libvirt = afterACrash();
  assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, [])), "runnerbox-box");
  assert.deepEqual([...libvirt.domains.keys()].sort(), ["box-linux-slot3", "boxteam-linux-slot1", "builder"]);
  assert.deepEqual([...libvirt.ours()], ["runnerbox-pool-box.marker"]);
  assert.ok(libvirt.deleted().every((volume) => volume.startsWith("runnerbox-box/")), "nothing outside the install's pool is named in a delete");
  assert.deepEqual(libvirt.calls.filter((call) => call.startsWith("destroy")).sort(), ["destroy box-linux-slot1", "destroy box-linux-slot2"]);
});

test("the first start makes the install's pool beside the configured one, marked for the install", async () => {
  const libvirt = fakeLibvirt();
  assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, [])), "runnerbox-box");
  assert.deepEqual(libvirt.calls, [
    "pool-define",
    "pool-start runnerbox-box",
    "pool-build runnerbox-box",
    "pool-start runnerbox-box",
    "vol-create-as runnerbox-box runnerbox-pool-box.marker 0 --format raw",
    "pool-autostart runnerbox-box",
  ]);
});

test("a first setup cut short at any step finishes on the next start", async () => {
  for (let cut = 1; cut <= 5; cut++) {
    const libvirt = fakeLibvirt();
    let changes = 0;
    const cutting: Virsh = async (args, xml) => {
      if (["pool-define", "pool-build", "pool-start", "vol-create-as", "pool-autostart"].includes(args[0] ?? "") && ++changes === cut) throw new Error("up was killed here");
      return libvirt.virsh(args, xml);
    };
    await recover(cutting, options(cutting, [], { stopAfter: 1 }));
    assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, [])), "runnerbox-box", `cut at change ${cut}`);
    assert.deepEqual([libvirt.pools.get("runnerbox-box")?.running, libvirt.pools.get("runnerbox-box")?.autostart, [...libvirt.ours()]], [true, true, ["runnerbox-pool-box.marker"]], `cut at change ${cut}`);
  }
});

test("a pool or directory up can't prove it made is refused, saying what to do, and nothing in it is deleted", async () => {
  const cases: Array<[string, (libvirt: ReturnType<typeof fakeLibvirt>) => void, RegExp]> = [
    ["a pool of that name runnerbox didn't define, even an empty one", (libvirt) => libvirt.pools.set("runnerbox-box", { path: "/runnerbox-box", running: false, autostart: false, uuid: "00000000-0000-4000-8000-000000000002" }), /wasn't defined by runnerbox/],
    ["another directory", (libvirt) => libvirt.pools.set("runnerbox-box", { path: "/srv/someone", running: true, autostart: false, uuid: jobPoolUuid("box") }), /keeps its volumes in \/srv\/someone/],
    ["a file named like the marker with more after it", (libvirt) => libvirt.dirs.set("/runnerbox-box", new Set(["runnerbox-pool-box.marker backup", "owner.qcow2"])), /already holds 2 file\(s\) and no runnerbox-pool-box\.marker/],
    ["a directory with files and no marker", (libvirt) => libvirt.dirs.set("/runnerbox-box", new Set(["theirs.qcow2"])), /already holds 1 file\(s\) and no runnerbox-pool-box\.marker/],
    ["a marker for another install", (libvirt) => libvirt.dirs.set("/runnerbox-box", new Set(["runnerbox-pool-other.marker", "x.qcow2"])), /is marked for another install \(runnerbox-pool-other\.marker\)/],
  ];
  for (const [name, set, why] of cases) {
    const libvirt = fakeLibvirt();
    libvirt.dirs.set("/srv/someone", new Set(["theirs.qcow2"]));
    set(libvirt);
    const lines: string[] = [];
    assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, lines, { stopAfter: 1 })), null, name);
    assert.match(lines[0] ?? "", why, name);
    assert.match(lines[0] ?? "", /isn't known to be runnerbox's\. Move it away/, name);
    assert.deepEqual(libvirt.deleted(), [], name);
    assert.notEqual(libvirt.pools.get("runnerbox-box")?.autostart, true, `${name}: not left starting with the host`);
  }
});

test("a pool directory that resolves to the configured pool's own is refused", async () => {
  const libvirt = fakeLibvirt();
  libvirt.dirs.set("/runnerbox-box", libvirt.dirs.get("/pool") ?? new Set());
  const lines: string[] = [];
  const realpath = async (path: string) => (path === "/runnerbox-box" ? "/pool" : path);
  assert.equal(await recover(libvirt.virsh, { ...options(libvirt.virsh, lines, { stopAfter: 1 }), realpath }), null);
  assert.match(lines[0] ?? "", /is default's own directory/);
  assert.deepEqual(libvirt.deleted(), []);
});

test("a VM that won't die, a failed delete, an unreadable domain or a builder that won't start is retried after a pause, saying why, until up stops", async () => {
  for (const fault of ["destroy", "vol-delete", "dumpxml", "start"]) {
    const libvirt = afterACrash();
    libvirt.builder().running = false;
    if (fault === "destroy") libvirt.world.stuck.add("box-linux-slot1");
    else libvirt.world.failing.add(fault);
    const wake = async () => {
      if (!libvirt.builder().running) await libvirt.virsh(["start", "builder"]);
    };
    const lines: string[] = [];
    assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, lines, { stopAfter: 2, wake })), null, fault);
    assert.equal(lines.length, 2, fault);
    assert.match(lines[0] ?? "", /trying again in 30 seconds: .*(stuck|libvirt still lists|internal error)/, fault);
    // Once it's fixed, the next try finishes.
    libvirt.world.stuck.clear();
    libvirt.world.failing.clear();
    assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, [], { wake })), "runnerbox-box", fault);
    assert.ok(libvirt.builder().running);
  }
});

test("a full pool with one VM that won't die frees up once it's gone", async () => {
  const libvirt = afterACrash();
  libvirt.world.stuck.add("box-linux-slot2");
  let waits = 0;
  const pool = await recover(libvirt.virsh, {
    ...options(libvirt.virsh, []),
    wait: async () => void (++waits === 2 && libvirt.world.stuck.clear()),
  });
  assert.equal(pool, "runnerbox-box");
  assert.equal(waits, 2);
  assert.deepEqual([...libvirt.ours()], ["runnerbox-pool-box.marker"]);
});

test("recovery cut short at any step finishes on the next start", async () => {
  for (let cut = 1; cut < 12; cut++) {
    const libvirt = afterACrash();
    let changes = 0;
    const cutting: Virsh = async (args, xml) => {
      if (["destroy", "vol-delete", "pool-start", "start"].includes(args[0] ?? "") && ++changes === cut) throw new Error("up was killed here");
      return libvirt.virsh(args, xml);
    };
    await recover(cutting, options(cutting, [], { stopAfter: 1 }));
    assert.equal(await recover(libvirt.virsh, options(libvirt.virsh, [])), "runnerbox-box", `cut at change ${cut}`);
    assert.deepEqual([...libvirt.ours()], ["runnerbox-pool-box.marker"], `cut at change ${cut}`);
    assert.ok(libvirt.deleted().every((volume) => volume.startsWith("runnerbox-box/")));
  }
});
