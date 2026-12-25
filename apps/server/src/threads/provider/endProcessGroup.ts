import type { ChildProcess } from "node:child_process";

// How long an agent's CLI and the rest of its process group have to stop on SIGTERM before SIGKILL,
// and then how long SIGKILL has before the stop gives up waiting.
const GRACE_MS = 2000;
// How often the group is looked at while it stops.
const WATCH_MS = 50;

// Ends a CLI spawned `detached` and the rest of its process group: SIGTERM now, then SIGKILL to
// whatever in the group is still there once the grace period is up. Resolves once the CLI has
// closed and its group is empty, or at most a grace period after SIGKILL, timed from the kill so
// an event loop paused through the first wait still kills. By then its pipes are destroyed, so a
// process outside the group that holds them open can't hold the stop up. The group is never
// signalled once it's been seen empty: only then can its ID be reused.
export function endProcessGroup(child: ChildProcess) {
  const { pid } = child;
  if (pid === undefined) return Promise.resolve();
  let closed = child.exitCode !== null || child.signalCode !== null;
  child.once("close", () => (closed = true));
  // Whether the signal reached the group, so with 0 whether it still has a member.
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, name);
      return true;
    } catch {
      return false;
    }
  };
  let empty = !signal("SIGTERM");
  const started = Date.now();
  let killedAt: number | null = null;
  return new Promise<void>((resolve) => {
    const watch = setInterval(() => {
      empty ||= !signal(0);
      if (empty && closed) {
        clearInterval(watch);
        return resolve();
      }
      if (killedAt === null) {
        if (Date.now() - started < GRACE_MS) return;
        if (!empty) signal("SIGKILL");
        killedAt = Date.now();
        return;
      }
      if (Date.now() - killedAt < GRACE_MS) return;
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy();
      clearInterval(watch);
      resolve();
    }, WATCH_MS);
  });
}
