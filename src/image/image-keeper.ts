import type { InTurn } from "../jobvm/in-turn.ts";
import type { LauncherEvent } from "../tracking/launcher-event.ts";

type ImageActions = {
  contextHash: () => Promise<string>;
  existsInVm: (tag: string) => Promise<boolean>;
  // The tag this kind last used, kept across restarts.
  lastGood: { read: () => Promise<string | null>; write: (tag: string) => Promise<void> };
  // Builds the context into `tag` in the VM. False when the build fails.
  build: (tag: string) => Promise<boolean>;
  // Removes `tag` from the VM. False when Docker refuses, as it does while a container uses it.
  remove: (tag: string) => Promise<boolean>;
  // Whether another kind uses `tag` now or would fall back to it, so it stays.
  namedElsewhere: (tag: string) => Promise<boolean>;
  // One queue for every kind's keeper on this VM, so no kind adopts a tag while another removes it.
  inTurn: InTurn;
  // Why there's no memory for a build right now, or null when there is.
  roomForJob: () => Promise<string | null>;
  log: (message: string) => void;
  record: (event: LauncherEvent) => void;
  now: () => number;
};

// Keeps a project's image built in the VM, tagged by its build context's hash. New containers use
// `current`; a running container keeps the image it started with, and older tags are removed once
// nothing uses them.
export function createImageKeeper(name: string, actions: ImageActions) {
  const { contextHash, existsInVm, lastGood, build, remove, namedElsewhere, inTurn, roomForJob, log, record, now } = actions;
  let current: string | null = null;
  // A tag that couldn't be recorded, tried again at the next refresh.
  let unrecorded: string | null = null;
  const recordCurrent = async (tag: string) => {
    unrecorded = await lastGood.write(tag).then(
      () => null,
      (error: unknown) => (log(`image: couldn't keep ${tag} as the last one used: ${error instanceof Error ? error.message : error}`), tag),
    );
  };
  const stale = new Set<string>();

  async function refresh() {
    await inTurn(async () => {
      if (unrecorded !== null && unrecorded === current) await recordCurrent(unrecorded);
      // After a restart, the tag last used stands in while it's still in the VM, before the context
      // is read, so one that won't build or is gone still leaves a working image.
      if (current !== null) return;
      const last = await lastGood.read();
      if (last && (await existsInVm(last))) {
        current = last;
        log(`image: new containers use ${last}, the last one used, until the context's tag is ready`);
      }
    });
    const tag = `${name}:${(await contextHash()).slice(0, 12)}`;
    // The current tag is checked too, so an image removed from the VM by any route gets rebuilt.
    const exists = await existsInVm(tag);
    if (tag !== current || !exists) {
      if (!exists) {
        const short = await roomForJob();
        if (short) return log(`image: not building ${tag} yet: ${short}`);
        log(`image: building ${tag}`);
        const startedAt = now();
        const ok = await build(tag);
        record({ event: "image_build", tag, startedAt: new Date(startedAt).toISOString(), durationMs: now() - startedAt, ok });
        if (!ok) return log(`image: ${tag} failed to build, so new containers keep ${current ?? "nothing"}`);
      }
      const taken = await inTurn(async () => {
        // Another kind may have removed it since it was checked.
        if (!(await existsInVm(tag))) return false;
        if (current && current !== tag) stale.add(current);
        // Going back to an earlier context makes a stale tag current again.
        stale.delete(tag);
        current = tag;
        log(`image: new containers use ${tag}`);
        await recordCurrent(tag);
        return true;
      });
      if (!taken) return log(`image: ${tag} was removed before it could be used, so it's built again at the next check`);
    }
    await prune();
  }

  // Removes old tags no container uses any more. Also called when a container ends, so a freed
  // tag doesn't wait for the next refresh.
  async function prune() {
    // One another kind still names stays stale, and goes once none does.
    for (const old of stale) {
      await inTurn(async () => {
        if (!(await namedElsewhere(old)) && (await remove(old))) stale.delete(old);
      });
    }
  }

  return { current: () => current, refresh, prune };
}
