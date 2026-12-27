import { integrityOf } from "./integrity.ts";
import { type LockedPackage, NPM_NAME, PUBLIC_NPM, VERSION } from "./lockedPackage.ts";

// Where a lockfile says an npm package came from: the archive's whole address (npm's, Yarn 1's, a
// pnpm `tarball`), a registry's address (bun's), or nothing, when the repository's own settings
// decide whether that's the public registry (`publicRegistry`, from registrySettings.ts).
export type NpmSource = { readonly address: string } | { readonly registry: string } | { readonly publicRegistry: boolean };

// The archive's address on each public npm registry, as npm and Yarn write it for this package.
const publicAddresses = (name: string, version: string) => PUBLIC_NPM.map((base) => `${base}${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`);
const withSlash = (url: string) => (url.endsWith("/") ? url : `${url}/`);

// Whether the lockfile itself says this package is the public registry's. A recorded address must
// be exactly the one the registry has for this name and version, a Yarn `#hash` aside, so an entry
// can't borrow another package's address. The address is never used: the server builds its own.
function fromPublicRegistry(name: string, version: string, source: NpmSource) {
  if ("address" in source) return publicAddresses(name, version).includes(source.address.replace(/#.*$/, ""));
  if ("registry" in source) return source.registry === "" || PUBLIC_NPM.includes(withSlash(source.registry));
  return null;
}

// One npm package from a lockfile, refused with a reason when it can't be read.
export function npmEntry(lockfile: string, name: string, version: string, source: NpmSource, sri: string | null | undefined): LockedPackage {
  const integrity = integrityOf(sri);
  const recorded = NPM_NAME.test(name) && VERSION.test(version) ? fromPublicRegistry(name, version, source) : false;
  const refused = !NPM_NAME.test(name) || !VERSION.test(version)
    ? "its name or version isn't one npm's registry could have"
    : recorded === false
      ? "the lockfile says it doesn't come from the public npm registry"
      : recorded === null && "publicRegistry" in source && !source.publicRegistry
        ? "the repository's registry settings, or its own scope, keep it from the public npm registry"
        : integrity === null
          ? "the lockfile has no SHA-256 or stronger hash to check it by"
          : null;
  return { ecosystem: "npm", name, version, lockfile, integrity, refused };
}
