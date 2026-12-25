import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_FREE_GIB } from "../setup/machine-step.ts";
import { JOB_SIZE_NAMES, maxSlots, sizeInstall, sizingReason, suggestedSize } from "./sizing.ts";

test("a machine gets medium jobs when one fits, small ones when only that fits, and none when nothing does", () => {
  const big = { memoryMiB: 32768, cpus: 8, diskFreeGiB: 465 };
  assert.equal(suggestedSize(big), "medium");
  assert.equal(maxSlots(big, "medium"), 2, "8 CPUs hold two 4-CPU jobs");

  const small = { memoryMiB: 8192, cpus: 4, diskFreeGiB: 200 };
  assert.deepEqual([suggestedSize(small), maxSlots(small, "small")], ["small", 1]);

  assert.equal(suggestedSize({ memoryMiB: 4096, cpus: 4, diskFreeGiB: 200 }), null);
});

test("one small job needs exactly the free disk setup check asks for, and the reason says when disk is the limit", () => {
  const machine = { memoryMiB: 32768, cpus: 8, diskFreeGiB: MIN_FREE_GIB };
  assert.equal(maxSlots(machine, "small"), 1);
  assert.equal(maxSlots({ ...machine, diskFreeGiB: MIN_FREE_GIB - 1 }, "small"), 0);
  assert.match(sizingReason(machine, "small"), /Disk is the limit/);
  assert.match(sizingReason({ ...machine, diskFreeGiB: 500 }, "small"), /CPUs are the limit/);
});

test("whatever fits, the VM leaves the host its share, and a slot waits until one more job can start", () => {
  for (const memoryMiB of [8192, 16384, 24576, 65536, 131072]) {
    for (const cpus of [2, 4, 8, 16, 32]) {
      const machine = { memoryMiB, cpus, diskFreeGiB: 2000 };
      for (const size of JOB_SIZE_NAMES) {
        for (let slots = 1; slots <= maxSlots(machine, size); slots++) {
          const { vm, limits, memoryFloor } = sizeInstall(machine, size, slots);
          assert.ok(vm.memoryMiB <= memoryMiB - Math.max(2048, memoryMiB / 8), `${memoryMiB} MiB, ${slots} ${size}`);
          assert.ok(vm.cpus <= cpus);
          assert.equal(`${memoryFloor.vmMiB}m`, limits.memoryReservation);
        }
      }
    }
  }
});
