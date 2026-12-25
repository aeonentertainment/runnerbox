import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeLibvirt } from "./fake-libvirt.ts";
import { jobVmMark, markOf } from "./job-vm-mark.ts";
import { tearDown } from "./tear-down.ts";

const slot = { install: "box", domain: "box-linux-slot1", pool: "runnerbox-box" };

// The stand-in libvirt with the install's own pool, slot 1's disk in it, and the same name's disk
// in the owner's pool too.
function withSlotDisk() {
  const libvirt = fakeLibvirt();
  libvirt.ownPool(["box-linux-slot1.qcow2", "box-golden-1.qcow2"]);
  libvirt.dirs.get("/pool")?.add("box-linux-slot1.qcow2");
  return libvirt;
}

test("a job VM with this install's mark is destroyed, then its disk is deleted from the install's own pool only", async () => {
  const libvirt = withSlotDisk();
  libvirt.leave("box-linux-slot1", ["/runnerbox-box/box-linux-slot1.qcow2"], jobVmMark("box", "box-golden-1.qcow2"));
  await tearDown(libvirt.virsh, slot);
  assert.deepEqual(libvirt.calls, ["destroy box-linux-slot1", "vol-delete --pool runnerbox-box box-linux-slot1.qcow2"]);
  assert.ok(libvirt.dirs.get("/pool")?.has("box-linux-slot1.qcow2"));
});

test("a domain with the slot's name but no mark, or another install's, is left alone, and says how to remove it", async () => {
  for (const mark of ["", jobVmMark("boxteam", "boxteam-golden-1.qcow2")]) {
    const libvirt = withSlotDisk();
    libvirt.leave("box-linux-slot1", ["/pool/box-linux-slot1.qcow2"], mark);
    await assert.rejects(tearDown(libvirt.virsh, slot), /isn't one of box's job VMs, so this slot won't start beside it\. .*`virsh --connect qemu:\/\/\/system destroy box-linux-slot1`, and only if .*dominfo box-linux-slot1` says "Persistent: yes", also `virsh --connect qemu:\/\/\/system undefine box-linux-slot1`/);
    assert.deepEqual(libvirt.calls, []);
  }
});

test("a VM that survives destroy keeps its disk", async () => {
  const libvirt = withSlotDisk();
  libvirt.leave("box-linux-slot1", ["/runnerbox-box/box-linux-slot1.qcow2"], jobVmMark("box", "box-golden-1.qcow2"));
  libvirt.world.stuck.add("box-linux-slot1");
  await assert.rejects(tearDown(libvirt.virsh, slot), /libvirt still lists box-linux-slot1/);
  assert.deepEqual(libvirt.deleted(), []);
});

test("only the exact mark libvirt writes back names an install", () => {
  const ns = "urn:runnerbox:job-vm:2";
  const mark = (inside: string) => `<domain><name>x</name><metadata>\n    ${inside}\n  </metadata></domain>`;
  assert.deepEqual(markOf(mark(`<runnerbox:job xmlns:runnerbox="${ns}" install="box" golden="box-golden-1.qcow2"/>`)), { install: "box", golden: "box-golden-1.qcow2" });
  assert.deepEqual(markOf(`<domain>${jobVmMark("box", "box-golden-1.qcow2")}</domain>`), { install: "box", golden: "box-golden-1.qcow2" });
  for (const xml of [
    mark(`<runnerbox:job xmlns:runnerbox="${ns}" install="box-team" golden="box-team-golden-1.qcow2"/>`),
    mark(`<runnerbox:job xmlns:runnerbox="${ns}" previous-install="box" install="box" golden="box-golden-1.qcow2"/>`),
    mark(`<!-- <runnerbox:job xmlns:runnerbox="${ns}" install="box" golden="box-golden-1.qcow2"/> -->`),
    mark(`<rb:job xmlns:rb="${ns}" install="box" golden="box-golden-1.qcow2"/>`),
    mark(`<runnerbox:job xmlns:runnerbox="urn:other" install="box" golden="box-golden-1.qcow2"/>`),
    mark(`<runnerbox:job xmlns:runnerbox="${ns}" install="box" golden="/pool/elsewhere.qcow2"/>`),
    mark(`<runnerbox:job xmlns:runnerbox="${ns}" install="box" golden="other-golden-1.qcow2"/>`),
    mark(`<runnerbox:job xmlns:runnerbox="${ns}" install="box" golden="box-golden-1.qcow2"/><x/>`),
    mark(`<runnerbox:job xmlns:runnerbox="${ns}" install="box&amp;" golden="box-golden-1.qcow2"/>`),
    `<domain>${jobVmMark("box", "box-golden-1.qcow2")}${jobVmMark("box", "box-golden-2.qcow2")}</domain>`,
  ]) {
    assert.equal(markOf(xml), null, xml);
  }
});
