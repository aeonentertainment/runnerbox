import { refusePublicScope } from "../github/public-scope.ts";
import { anyRunnerBusy, mintRegistration, removeDeadRunners, removeRunner, type Removal, runnerEnd, type RunnerScope } from "../github/runner-registration.ts";
import { readTokenFile } from "../launcher/token-file.ts";

// Everything `up` asks of GitHub about its runners. A token file answers it on the host, or
// `runnerbox serve` does with its GitHub App sign-in, so `up` never holds that sign-in.
export type Registrar = {
  // A registration for one job. Treat `jitConfig` as a secret. Refuses a scope public
  // repositories could reach unless the install allows them.
  mint: (runnerName: string, label: string) => Promise<{ runnerId: number; jitConfig: string }>;
  // Throws when GitHub can't say whether the runner went, or `signal` ends the wait.
  remove: (runnerId: number, signal?: AbortSignal) => Promise<Removal>;
  // Fails when GitHub can't say, which callers take as busy.
  anyBusy: (runnerIds: ReadonlyArray<number>) => Promise<boolean>;
  // Removes one kind's runners left by an `up` that stopped without removing them: offline, idle,
  // and registered before this epoch second. Returns their names.
  removeDead: (prefix: string, before: number) => Promise<ReadonlyArray<string>>;
  // When GitHub stops sending jobs to runners of `version` here, or null when no date is set.
  // Throws when GitHub can't say.
  runnerEnd: (version: string) => Promise<string | null>;
};

type TokenInstall = { scope: RunnerScope; tokenFile: string; allowPublicRepos: boolean };

// The token file is read for each call, so it can be rotated in place.
export function tokenRegistrar({ scope, tokenFile, allowPublicRepos }: TokenInstall): Registrar {
  return {
    mint: async (runnerName, label) => {
      const token = await readTokenFile(tokenFile);
      if (!allowPublicRepos) await refusePublicScope(scope, token);
      return mintRegistration({ scope, token, runnerName, label });
    },
    remove: async (runnerId, signal) => removeRunner({ scope, token: await readTokenFile(tokenFile), runnerId, signal }),
    anyBusy: async (runnerIds) => anyRunnerBusy({ scope, token: await readTokenFile(tokenFile), runnerIds }),
    removeDead: async (prefix, before) => removeDeadRunners({ scope, token: await readTokenFile(tokenFile), prefix, before }),
    runnerEnd: async (version) => runnerEnd({ scope, token: await readTokenFile(tokenFile), version }),
  };
}
