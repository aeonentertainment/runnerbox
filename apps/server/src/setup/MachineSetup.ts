import type { CpuUser, SetupReport } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { checkMachine, isReady } from "runnerbox/src/setup/check-machine.ts";
import { cpuByUnit } from "runnerbox/src/tracking/cpu-by-unit.ts";
import { createLocalProbe } from "runnerbox/src/setup/probe.ts";

// This server's machine: whether it's ready to host runnerbox's VM, from the core's setup checks,
// and who uses its CPU now. Only reads: fixes need sudo, which never goes through the server.
export class MachineSetup extends Context.Service<MachineSetup, { readonly check: Effect.Effect<SetupReport>; readonly cpuUse: Effect.Effect<ReadonlyArray<CpuUser>> }>()(
  "runnerbox/server/setup/MachineSetup",
) {}

export const layer = Layer.succeed(
  MachineSetup,
  MachineSetup.of({
    check: Effect.promise(async () => {
      const steps = await checkMachine(createLocalProbe());
      return { ready: isReady(steps), steps };
    }),
    cpuUse: Effect.promise(() => cpuByUnit()),
  }),
);
