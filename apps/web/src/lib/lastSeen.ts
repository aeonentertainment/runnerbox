import type { RunnerMachine } from "../state/runnerMachines.ts";

// A machine whose runners are its last look rather than now: not connected this moment, while
// offline or reconnecting, or runnerbox on it has stopped reporting. The page's headline, counts,
// lanes and note all go by this one test.
export const offline = (connection: RunnerMachine["connection"]) => connection !== "connected";
export const lastSeen = (machine: Pick<RunnerMachine, "install" | "connection">) => offline(machine.connection) || machine.install?.stale === true;
