import type { RunnerMachine } from "../state/runnerMachines.ts";

// A machine whose runners are its last look rather than now: offline, or Runnerbox on it has stopped reporting.
export const lastSeen = (machine: Pick<RunnerMachine, "install" | "connection">) => machine.connection === "disconnected" || machine.install?.stale === true;
