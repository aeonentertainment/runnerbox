import { integrityOf } from "./integrity.ts";
import { type LockedPackage, NPM_NAME, PUBLIC_NPM, VERSION } from "./lockedPackage.ts";

// One npm package from a lockfile that records where it came from (npm's, yarn's), or, for one that
// records only a hash (pnpm's, bun's), what the repository's own registry settings say: `resolved`
// is the archive's address when the lockfile gives one, else null with `publicRegistry` saying
// whether the repository leaves that package to the public registry. The address itself is never
// used: it's written by whoever wrote the lockfile, so it only decides whether to ask at all.
export function npmEntry(lockfile: string, name: string, version: string, source: { readonly resolved: string | null; readonly publicRegistry: boolean }, sri: string | null | undefined): LockedPackage {
  const integrity = integrityOf(sri);
  const refused = !NPM_NAME.test(name) || !VERSION.test(version)
    ? "its name or version isn't one npm's registry could have"
    : source.resolved !== null && !PUBLIC_NPM.some((start) => source.resolved?.startsWith(start))
      ? "the lockfile says it doesn't come from the public npm registry"
      : source.resolved === null && !source.publicRegistry
        ? "the repository's registry settings send it somewhere other than the public npm registry"
        : integrity === null
          ? "the lockfile has no SHA-256 or stronger hash to check it by"
          : null;
  return { ecosystem: "npm", name, version, lockfile, integrity, refused };
}
