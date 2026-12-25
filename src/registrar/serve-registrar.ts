import { type } from "arktype";
import { registrarSocketPath, RunnerVersion } from "./protocol.ts";
import type { Registrar } from "./registrar.ts";
import { askServe as ask } from "./serve-socket.ts";

type ServeInstall = { org: string; allowPublicRepos: boolean; stateDir: string };

// A registrar that asks `runnerbox serve`, which calls GitHub with its App sign-in. `up` never
// sees that sign-in, only each job's registration.
export function serveRegistrar({ org, allowPublicRepos, stateDir }: ServeInstall): Registrar {
  const path = registrarSocketPath(stateDir);
  return {
    mint: async (runnerName, label) => {
      const answer = await ask(path, { op: "mint", org, runnerName, label, allowPublicRepos });
      if (!("jitConfig" in answer)) throw new Error("runnerbox serve answered a registration without one");
      return { runnerId: answer.runnerId, jitConfig: answer.jitConfig };
    },
    remove: async (runnerId, signal) => {
      const answer = await ask(path, { op: "remove", org, runnerId }, signal);
      if (!("removed" in answer)) throw new Error("runnerbox serve didn't say whether it removed the runner");
      return answer.removed ? "removed" : answer.because;
    },
    anyBusy: async (runnerIds) => {
      const answer = await ask(path, { op: "busy", org, runnerIds: [...runnerIds] });
      if (!("busy" in answer)) throw new Error("runnerbox serve didn't say whether runners are busy");
      return answer.busy;
    },
    removeDead: async (prefix, before) => {
      const answer = await ask(path, { op: "remove-dead", org, prefix, before });
      if (!("dead" in answer)) throw new Error("runnerbox serve didn't say which runners it removed");
      return answer.dead;
    },
    runnerEnd: async (version) => {
      const checked = RunnerVersion(version);
      if (checked instanceof type.errors) throw new Error(`${version} isn't a runner version`);
      const answer = await ask(path, { op: "runner-end", org, version: checked });
      if (!("endsAt" in answer)) throw new Error("runnerbox serve didn't say when the runner's jobs end");
      return answer.endsAt;
    },
  };
}
