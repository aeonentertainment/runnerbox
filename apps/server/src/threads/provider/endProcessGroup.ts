import type { ChildProcess } from "node:child_process";

// How long an agent's CLI has to stop on SIGTERM before it's killed.
const GRACE_MS = 2000;

// Ends a CLI spawned `detached`, and everything it started: its group gets SIGTERM now, and SIGKILL
// once the grace period is up if it's still there. Resolves once the CLI has closed, so a stopped
// turn never leaves it running, and nothing it writes outlives what's cleaned up after.
export function endProcessGroup(child: ChildProcess) {
  const { pid } = child;
  const closed = new Promise<void>((resolve) => {
    if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("close", () => resolve());
  });
  if (pid === undefined) return closed;
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      // The group is already gone.
    }
  };
  signal("SIGTERM");
  const timer = setTimeout(() => signal("SIGKILL"), GRACE_MS);
  return closed.finally(() => clearTimeout(timer));
}
