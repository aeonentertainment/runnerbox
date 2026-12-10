import type { CpuUser, MachineSetupStatus, SetupReport } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { checkMachine, isReady } from "runnerbox/src/setup/check-machine.ts";
import { cpuByUnit } from "runnerbox/src/tracking/cpu-by-unit.ts";
import { createLocalProbe } from "runnerbox/src/setup/probe.ts";
import { Supervision, type ChildContext } from "../update/Supervision.ts";
import { ON_A_MAC, setupStatus } from "./setupStatus.ts";

// This server's machine: whether it's ready to host runnerbox's VM, from the core's setup checks,
// and who uses its CPU now. Only reads: fixes need sudo, which never goes through the server.
// `status` adds the commands a person runs on the machine to fix what the check found.
export class MachineSetup extends Context.Service<
  MachineSetup,
  { readonly check: Effect.Effect<SetupReport>; readonly status: Effect.Effect<MachineSetupStatus>; readonly cpuUse: Effect.Effect<ReadonlyArray<CpuUser>> }
>()("runnerbox/server/setup/MachineSetup") {}

// The runnerbox.js a person runs. Under the supervisor that's its file: after an update this server
// started from the download, which the supervisor then renamed over that file. Otherwise argv[1],
// which is src/main.ts in a checkout.
export const runnerboxFile = (context: ChildContext | null, argv: ReadonlyArray<string>) => context?.file ?? argv[1] ?? "runnerbox.js";

export const layer = Layer.effect(
  MachineSetup,
  Effect.gen(function* () {
    const { context } = yield* Supervision;
    return MachineSetup.of({
      check: Effect.promise(async () => {
        const steps = await checkMachine(createLocalProbe());
        return { ready: isReady(steps), steps };
      }),
      status: Effect.promise(async () => {
        if (process.platform === "darwin") return ON_A_MAC;
        const probe = createLocalProbe();
        return setupStatus(await checkMachine(probe), { node: process.execPath, file: runnerboxFile(context, process.argv), user: probe.user });
      }),
      cpuUse: Effect.promise(() => cpuByUnit()),
    });
  }),
);
