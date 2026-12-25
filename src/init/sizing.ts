// How big one job's container is. Medium fits most test suites; large is for builds that link big
// binaries or run many browsers.
export const JOB_SIZES = {
  small: { cpus: 2, memoryMiB: 4096 },
  medium: { cpus: 4, memoryMiB: 8192 },
  large: { cpus: 8, memoryMiB: 16384 },
} as const;

export const JOB_SIZE_NAMES = ["small", "medium", "large"] as const;
export type JobSize = (typeof JOB_SIZE_NAMES)[number];

export type Machine = { memoryMiB: number; cpus: number; diskFreeGiB: number };

const GIB = 1024;
// Docker, the VM's own system and the image cache, beside the jobs.
const VM_OVERHEAD_MIB = 1536;
const VM_SWAP_GIB = 4;
// The images and the VM's system, then each job's checkout, caches and build output.
const VM_BASE_DISK_GIB = 40;
const DISK_PER_JOB_GIB = 20;
// Left free on the host's disk, for its own updates and logs.
const HOST_DISK_SPARE_GIB = 20;

// What the host keeps for itself: 2 GiB, or an eighth of a big machine.
const hostKeepsMiB = (memoryMiB: number) => Math.max(2 * GIB, Math.round(memoryMiB / 8));

// How many jobs of `size` fit at once: by memory left after the host and the VM's own needs, by
// disk, and by CPUs, each job getting its own.
export function maxSlots(machine: Machine, size: JobSize) {
  const job = JOB_SIZES[size];
  const byMemory = Math.floor((machine.memoryMiB - hostKeepsMiB(machine.memoryMiB) - VM_OVERHEAD_MIB) / job.memoryMiB);
  const byDisk = Math.floor((machine.diskFreeGiB - HOST_DISK_SPARE_GIB - VM_BASE_DISK_GIB) / DISK_PER_JOB_GIB);
  const byCpus = Math.floor(machine.cpus / job.cpus);
  return Math.max(0, Math.min(byMemory, byDisk, byCpus, 64));
}

// The biggest size that fits at least once, up to medium, which most suites need.
export function suggestedSize(machine: Machine): JobSize | null {
  return (["medium", "small"] as const).find((size) => maxSlots(machine, size) > 0) ?? null;
}

// The VM and container for `slots` jobs of `size`, with floors that let a slot register only while
// the host and the VM each have room for one more job to start.
export function sizeInstall(machine: Machine, size: JobSize, slots: number) {
  const job = JOB_SIZES[size];
  const reservationMiB = job.memoryMiB / 2;
  return {
    vm: {
      cpus: Math.min(machine.cpus, slots * job.cpus),
      memoryMiB: slots * job.memoryMiB + VM_OVERHEAD_MIB,
      diskGiB: VM_BASE_DISK_GIB + slots * DISK_PER_JOB_GIB,
      swapGiB: VM_SWAP_GIB,
    },
    limits: {
      memory: `${job.memoryMiB}m`,
      memoryReservation: `${reservationMiB}m`,
      memorySwap: `${job.memoryMiB + 2 * GIB}m`,
      cpus: job.cpus,
      pids: 4096,
      shmSize: "1g",
    },
    // The VM's floor is a job's reservation, as docs/linux-runners.md asks.
    memoryFloor: { hostMiB: 1024, vmMiB: reservationMiB },
  };
}

// One line on why: what the machine has, and what that leaves for jobs.
export function sizingReason(machine: Machine, size: JobSize) {
  const job = JOB_SIZES[size];
  const most = maxSlots(machine, size);
  return `${Math.floor(machine.memoryMiB / GIB)} GiB, ${machine.cpus} CPUs and ${machine.diskFreeGiB} GiB free here: after ${Math.round(hostKeepsMiB(machine.memoryMiB) / GIB)} GiB for this machine, room for ${most} ${size} job${most === 1 ? "" : "s"} at once (${job.cpus} CPUs and ${job.memoryMiB / GIB} GiB each).`;
}
