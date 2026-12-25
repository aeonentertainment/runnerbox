import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeLibvirt } from "./fake-libvirt.ts";
import { createGoldenDisk } from "./golden-disk.ts";
import { createTurns } from "./in-turn.ts";
import { jobVmMark } from "./job-vm-mark.ts";

// A builder whose Docker holds `world.tags`, with the install's own pool holding an earlier copy.
function fakes({ room = 9 } = {}) {
  const libvirt = fakeLibvirt({ room });
  const { world, builder } = libvirt;
  libvirt.ownPool(["box-golden-5.qcow2"]);
  const golden = createGoldenDisk(
    { install: "box", domain: "builder", disk: "/pool/builder.qcow2", diskPool: "default", pool: "runnerbox-box" },
    {
      virsh: libvirt.virsh,
      inTurn: createTurns(),
      builderTags: async () => {
        if (!builder().running) throw new Error("builder is down");
        return `${world.tags.join("\n")}\n`;
      },
      wait: async (ms) => void (world.time += ms),
      now: () => world.time,
      wall: () => world.time,
      log: () => {},
      stopping: () => false,
    },
  );
  // The copies in the install's pool, without its marker.
  const copies = () => [...libvirt.ours()].filter((volume) => !volume.endsWith(".marker"));
  return { ...libvirt, golden, copies };
}

test("a copy goes from the builder's pool into the install's own, with the builder stopped, after unused copies are deleted", async () => {
  const { golden, calls, copies, deleted } = fakes();
  const held = await golden.hold("app:aaa");
  assert.equal(held.volume, "box-golden-100.qcow2");
  assert.deepEqual(calls, [
    "vol-delete --pool runnerbox-box box-golden-5.qcow2",
    "shutdown builder",
    "vol-create-from --pool runnerbox-box --inputpool default --vol /pool/builder.qcow2 --file",
    "start builder",
  ]);
  assert.deepEqual(copies(), ["box-golden-100.qcow2"]);
  assert.ok(deleted().every((volume) => volume.startsWith("runnerbox-box/")));
});

test("a copy one of the install's job VMs was booted from is kept, and so is one a slot holds", async () => {
  const { golden, ours, leave, world } = fakes();
  leave("box-linux-slot2", ["/runnerbox-box/box-linux-slot2.qcow2"], jobVmMark("box", "box-golden-5.qcow2"));
  const first = await golden.hold("app:aaa");
  world.tags.push("app:bbb");
  world.time += 60_000;
  await golden.hold("app:bbb");
  assert.ok(ours().has("box-golden-5.qcow2") && ours().has(first.volume));
  await first.release();
  assert.ok(!ours().has(first.volume));
});

test("a copy being made isn't deleted by a job VM that ends meanwhile", async () => {
  const { golden, ours, world } = fakes();
  const first = await golden.hold("app:aaa");
  world.tags.push("app:bbb");
  world.time += 60_000;
  let open = () => {};
  world.copyGate = new Promise<void>((resolve) => (open = resolve));
  const second = golden.hold("app:bbb");
  await new Promise((resolve) => setImmediate(resolve));
  const released = first.release();
  await new Promise((resolve) => setImmediate(resolve));
  open();
  assert.equal((await second).volume, "box-golden-160.qcow2");
  await released;
  assert.ok(ours().has("box-golden-160.qcow2") && !ours().has(first.volume));
});

test("a copy that doesn't fit leaves the builder running, and its leftover goes before the next", async () => {
  const { golden, builder, copies, world } = fakes({ room: 0 });
  await assert.rejects(golden.hold("app:aaa"), /no space left on device/);
  assert.equal(builder().running, true);
  world.room = 1;
  world.time += 60_000;
  assert.equal((await golden.hold("app:aaa")).volume, "box-golden-160.qcow2");
  assert.deepEqual(copies(), ["box-golden-160.qcow2"]);
});

test("slots share one copy until an image it lacks is asked for, and an image the builder lacks is refused", async () => {
  const { golden, calls, world } = fakes();
  const [first, second] = await Promise.all([golden.hold("app:aaa"), golden.hold()]);
  assert.equal(first.volume, second.volume);
  assert.equal(calls.filter((call) => call.startsWith("vol-create-from")).length, 1);
  world.tags.push("app:bbb");
  world.time += 60_000;
  assert.notEqual((await golden.hold("app:bbb")).volume, first.volume);
  await assert.rejects(golden.hold("app:missing"), /app:missing isn't in the builder/);
});

test("a builder that won't start after a good copy is woken again until it answers, and says so", async () => {
  const libvirt = fakeLibvirt();
  libvirt.ownPool();
  const lines: string[] = [];
  let starts = 0;
  const golden = createGoldenDisk(
    { install: "box", domain: "builder", disk: "/pool/builder.qcow2", diskPool: "default", pool: "runnerbox-box" },
    {
      virsh: async (args, xml) => {
        if (args[0] === "start" && ++starts < 3) throw new Error("virsh start failed: error: Cannot access storage file");
        return libvirt.virsh(args, xml);
      },
      inTurn: createTurns(),
      builderTags: async () => {
        if (!libvirt.builder().running) throw new Error("builder is down");
        return "app:aaa\n";
      },
      wait: async (ms) => void (libvirt.world.time += ms),
      now: () => libvirt.world.time,
      wall: () => libvirt.world.time,
      log: (line) => void lines.push(line),
      stopping: () => false,
    },
  );
  await golden.hold("app:aaa");
  assert.ok(libvirt.builder().running);
  assert.equal(lines.filter((line) => /didn't come back after its copy, trying again in 30 seconds: .*Cannot access storage file/.test(line)).length, 2);
});
