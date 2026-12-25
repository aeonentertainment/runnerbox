import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildInVm } from "../image/build-in-vm.ts";
import { createBaseKeeper } from "../image/base-keeper.ts";
import { BASE_NAME, baseFiles, imagesNamed, NOT_KEPT } from "../image/base-images.ts";
import type { InTurn } from "../jobvm/in-turn.ts";
import type { LauncherEvent } from "../tracking/launcher-event.ts";
import { readFromVm } from "../vm/run-in-vm.ts";
import { every } from "./every.ts";
import type { RunnerType, VmInstall } from "./launcher-config.ts";
import type { SlotState } from "./slot-state.ts";

const CHECK_MS = 5 * 60_000;

// Which of runnerbox's images a kind names: as its prebuilt reference, or in its context's
// Dockerfile, read again each time so a changed FROM counts. A Dockerfile that can't be read is
// taken to start FROM runnerbox-base, as the docs tell it to.
const textOf = async (kind: RunnerType) => (typeof kind.image === "string" ? kind.image : await readFile(join(kind.image.context, "Dockerfile"), "utf8").catch(() => BASE_NAME));
export async function imagesOf(kind: RunnerType) {
  return imagesNamed(await textOf(kind));
}
// The tags of runnerbox-base a kind names by hash, as a prebuilt reference or in its FROM.
const pinnedBy = async (kind: RunnerType) => [...(await textOf(kind)).matchAll(new RegExp(`(?<![\\w./:-])${BASE_NAME}:([0-9a-f]{12})(?![\\w./:-])`, "g"))].map((match) => match[1] ?? "");

// Starts keeping runnerbox-base current in the VM, or its builder with job VMs, when any kind
// builds on it. Kinds that start from it wait while none is there; once one is, jobs carry on with
// it while a newer one builds. Kinds that don't use it never wait for it.
export async function startBases({
  config,
  kinds,
  inBuilder,
  roomForJob,
  record,
  slotState,
}: {
  config: VmInstall;
  kinds: ReadonlyArray<RunnerType>;
  inBuilder: InTurn;
  roomForJob: () => Promise<string | null>;
  record: (event: LauncherEvent) => void;
  slotState: SlotState;
}) {
  const { vm } = config;
  const named = async () => new Set((await Promise.all(kinds.map(imagesOf))).flat());
  const keeper = createBaseKeeper({
    install: config.name,
    files: await baseFiles(),
    pinned: async () => new Set((await Promise.all(kinds.map(pinnedBy))).flat()),
    read: (command) => inBuilder(() => readFromVm({ vm, command })),
    build: (dir, tag) => inBuilder(() => buildInVm({ vm, context: dir, tag })),
    roomForJob,
    report: (status) => slotState.base(BASE_NAME, status),
    log: (line) => console.log(line),
    record,
    now: Date.now,
  });
  const failed = (error: unknown) => console.log(`image: ${BASE_NAME}: ${error instanceof Error ? error.message : error}, so nothing in the VM is changed until the next check`);
  // Only when a kind builds on the base, directly or through an image on it. Those images are the
  // owner's to rebuild on it, for now, and the app says so.
  const refresh = async () => {
    const images = await named();
    for (const name of NOT_KEPT) if (images.has(name)) slotState.base(name, "not_kept");
    if (images.size > 0) await keeper.refresh().catch(failed);
  };
  // What the VM has, read before any kind works out its tag, then the first pass, which builds the
  // base if it's missing while kinds that need it wait.
  await keeper.look().catch(failed);
  void refresh();
  every(CHECK_MS, refresh);
  return {
    ...keeper,
    // Why `kind` can't build or register yet: it starts from runnerbox-base and none is in the VM
    // to start from. Checked each time, so it holds after a hand-over too, not only at start.
    waitFor: async (kind: RunnerType) => ((await imagesOf(kind)).includes(BASE_NAME) && !keeper.usable() ? `${BASE_NAME} isn't in the VM yet` : null),
  };
}

export type Bases = Awaited<ReturnType<typeof startBases>>;
