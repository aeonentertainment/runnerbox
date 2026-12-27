import { PUBLIC_NPM } from "./lockedPackage.ts";
import { npmrcRegistries, type RegistrySetting } from "./npmrc.ts";
import { workspaceRegistries } from "./pnpmWorkspace.ts";

// The repository's own word on where its npm packages come from, for lockfiles that record no
// address (pnpm's, bun's): its .npmrc files, pnpm-workspace.yaml files and bunfig.toml files, each
// as a file's text or null for one that's there but couldn't be read, and the scopes it publishes
// under.
export type RepositorySettings = {
  readonly npmrc: ReadonlyArray<string | null>;
  readonly pnpmWorkspace: ReadonlyArray<string | null>;
  readonly bunfig: ReadonlyArray<string | null>;
  // Scopes the repository's own package names use, and its owner's, which its private packages
  // usually share: never taken as public without an address in the lockfile.
  readonly ownScopes: ReadonlySet<string>;
};

const normalized = (url: string) => (url.endsWith("/") ? url : `${url}/`);

// Whether a package with no address in its lockfile may be asked of the public registry. Only what
// is understood completely can say "public"; everything else is private: a settings file that can't
// be read or understood keeps every such package back, as does a bunfig.toml naming any registry or
// scope (bun's scopes can point anywhere); a scope two settings give different addresses is
// private; and so is the repository's own scope, or its owner's.
export function publicRegistryFor(settings: RepositorySettings, forBun: boolean): (name: string) => boolean {
  if (forBun && settings.bunfig.some((body) => body === null || /registry|scopes/i.test(body))) return () => false;
  const parsed: Array<ReadonlyArray<RegistrySetting> | null> = [
    ...settings.npmrc.map((body) => (body === null ? null : npmrcRegistries(body))),
    ...settings.pnpmWorkspace.map((body) => (body === null ? null : workspaceRegistries(body))),
  ];
  const addresses = new Map<string, Set<string>>();
  for (const found of parsed) {
    if (found === null) return () => false;
    for (const [scope, address] of found) addresses.set(scope, (addresses.get(scope) ?? new Set()).add(normalized(address)));
  }
  // A scope's own setting, else the default one, must be a single public address; none means npm's.
  const isPublic = (scope: string) => {
    const set = addresses.get(scope) ?? addresses.get("");
    return set === undefined || (set.size === 1 && PUBLIC_NPM.includes([...set][0]!));
  };
  return (name) => {
    const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")).toLowerCase() : null;
    if (scope !== null && settings.ownScopes.has(scope)) return false;
    return isPublic(scope !== null && addresses.has(scope) ? scope : "");
  };
}
