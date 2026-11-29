import type { RunnerScope } from "../github/runner-registration.ts";
import { type Registrar, tokenRegistrar } from "./registrar.ts";
import { serveRegistrar } from "./serve-registrar.ts";

type Install = { scope: RunnerScope; tokenFile?: string; allowPublicRepos: boolean };

// The install's registrar: its token file, or `runnerbox serve` for an org registered through the App.
export function registrarFor({ scope, tokenFile, allowPublicRepos }: Install, stateDir: string): Registrar {
  if (tokenFile) return tokenRegistrar({ scope, tokenFile, allowPublicRepos });
  if ("org" in scope) return serveRegistrar({ org: scope.org, allowPublicRepos, stateDir });
  throw new Error("githubApp registers runners for an org. A repository's scope needs a tokenFile.");
}
