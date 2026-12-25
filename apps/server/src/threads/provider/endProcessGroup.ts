import type { ChildProcess } from "node:child_process";

// How long an agent's CLI and what it started have to stop on SIGTERM before they're killed.
const GRACE_MS = 2000;
// How often the group is looked at while it stops.
const WATCH_MS = 50;

// Ends a CLI spawned `detached`, and everything it started: its group gets SIGTERM now, and SIGKILL
// once the grace period is up if anything in it is still there, the CLI or what it left behind.
// Resolves once the CLI has closed and its group is gone, so a stopped turn leaves nothing running.
// The group is watched until it's empty and never signalled after: only then can its ID be reused.
export function endProcessGroup(child: ChildProcess) {
  const { pid } = child;
  if (pid === undefined) return Promise.resolve();
  const closed = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("close", () => resolve());
  });
  // Whether the signal reached the group, so with 0 whether it still has a member.
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, name);
      return true;
    } catch {
      return false;
    }
  };
  signal("SIGTERM");
  const started = Date.now();
  let killed = false;
  const gone = new Promise<void>((resolve) => {
    const watch = setInterval(() => {
      const waited = Date.now() - started;
      // Another grace period after SIGKILL is for a process stuck where no signal reaches it.
      if (!signal(0) || waited >= 2 * GRACE_MS) {
        clearInterval(watch);
        return resolve();
      }
      if (waited >= GRACE_MS && !killed) killed = signal("SIGKILL");
    }, WATCH_MS);
  });
  return Promise.all([closed, gone]).then(() => undefined);
}
