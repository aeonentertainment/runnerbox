import type { RunnerMachine } from "../state/runnerMachines.ts";

// One bay size per page, so bays line up across machines: regular while every machine shown has
// this many runners or fewer, compact once any has more.
export const REGULAR_BAYS_AT_MOST = 12;

export type BaySize = "regular" | "compact";

export const baySize = (machines: ReadonlyArray<{ readonly install: { readonly runners: ReadonlyArray<unknown> } | null }>): BaySize =>
  machines.some((machine) => (machine.install?.runners.length ?? 0) > REGULAR_BAYS_AT_MOST) ? "compact" : "regular";

// A machine whose bays are its last look rather than now: offline, or Runnerbox on it has stopped reporting.
export const lastSeen = (machine: Pick<RunnerMachine, "install" | "connection">) => machine.connection === "disconnected" || machine.install?.stale === true;
