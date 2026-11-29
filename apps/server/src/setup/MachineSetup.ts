import type { SetupReport } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { checkMachine, isReady } from "runnerbox/src/setup/check-machine.ts";
import { createLocalProbe } from "runnerbox/src/setup/probe.ts";

// Whether this server's machine is ready to host runnerbox's VM, from the core's setup checks.
// Only reads: fixes need sudo, which never goes through the server.
export class MachineSetup extends Context.Service<MachineSetup, { readonly check: Effect.Effect<SetupReport> }>()("runnerbox/server/setup/MachineSetup") {}

export const layer = Layer.succeed(
  MachineSetup,
  MachineSetup.of({
    check: Effect.promise(async () => {
      const steps = await checkMachine(createLocalProbe());
      return { ready: isReady(steps), steps };
    }),
  }),
);
