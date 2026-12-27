import { PUBLIC_NPM } from "./lockedPackage.ts";
import { npmrcRegistries } from "./npmrc.ts";
import { workspaceRegistries } from "./pnpmWorkspace.ts";

// The repository's own word on where its npm packages come from, for lockfiles that record no
// address (pnpm's, bun's): its .npmrc files, pnpm-workspace.yaml files and bunfig.toml files, each
// as a file's text or null for one that's there but couldn't be read, and the scopes it publishes
// under. A setting file that can't be read or understood keeps every such package from being asked
// for. A bunfig.toml that names any registry or scope does too, as bun's scopes can point anywhere.
export type RepositorySettings = {
  readonly npmrc: ReadonlyArray<string | null>;
  readonly pnpmWorkspace: ReadonlyArray<string | null>;
  readonly bunfig: ReadonlyArray<string | null>;
  // Scopes the repository's own package names use, and its owner's, which its private packages
  // usually share: never taken as public without an address in the lockfile.
  readonly ownScopes: ReadonlySet<string>;
};

const normalized = (url: string) => (url.endsWith("/") ? url : `${url}/`);

// Whether a package with no address in its lockfile may be asked of the public registry.
export function publicRegistryFor(settings: RepositorySettings, forBun: boolean): (name: string) => boolean {
  const parsed = [...settings.npmrc.map((body) => (body === null ? null : npmrcRegistries(body))), ...settings.pnpmWorkspace.map((body) => (body === null ? null : workspaceRegistries(body)))];
  const bunNamesOne = forBun && settings.bunfig.some((body) => body === null || /registry|scopes/i.test(body));
  if (bunNamesOne || parsed.includes(null)) return () => false;
  const registries = new Map<string, string>();
  for (const found of parsed) for (const [scope, url] of found ?? []) registries.set(scope, url);
  const isPublic = (url: string | undefined) => url === undefined || PUBLIC_NPM.includes(normalized(url));
  return (name) => {
    const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")) : null;
    if (scope !== null && settings.ownScopes.has(scope.toLowerCase())) return false;
    return scope !== null && registries.has(scope) ? isPublic(registries.get(scope)) : isPublic(registries.get(""));
  };
}
