import type { LockedPackage } from "./lockedPackage.ts";
import { npmEntry } from "./npmEntry.ts";

// A key under `packages:`, without quotes, its leading `/` (lockfile versions 5 and 6) or peers'
// suffix: `name@version` from version 6 on, `name/version` in 5.
function nameAndVersion(key: string) {
  const bare = key.replace(/^'(.*)'$/, "$1").replace(/^\//, "").replace(/\(.*$/, "");
  const at = bare.lastIndexOf("@");
  if (at > 0) return { name: bare.slice(0, at), version: bare.slice(at + 1) };
  const slash = bare.lastIndexOf("/");
  return slash > 0 ? { name: bare.slice(0, slash), version: bare.slice(slash + 1) } : null;
}

// The packages in a pnpm-lock.yaml, read line by line from its `packages:` section, which pnpm writes
// in one fixed shape: a two-space key, then a four-space `resolution: {...}` with the archive's
// `integrity`. pnpm leaves out the address of a package from the registry it was configured with, so
// `publicFor` says whether the repository's own settings leave that package to the public registry;
// a `tarball` address, a git or directory package, decides for itself.
export function pnpmLock(lockfile: string, body: string, publicFor: (name: string) => boolean): ReadonlyArray<LockedPackage> {
  const found: LockedPackage[] = [];
  let inPackages = false;
  let current: { readonly name: string; readonly version: string } | null = null;
  for (const line of body.split("\n")) {
    if (/^\S/.test(line)) {
      inPackages = line.trimEnd() === "packages:";
      current = null;
      continue;
    }
    if (!inPackages) continue;
    const key = /^ {2}(\S.*):\s*$/.exec(line);
    if (key) {
      current = nameAndVersion(key[1]!);
      continue;
    }
    const resolution = /^ {4}resolution: \{(.*)\}\s*$/.exec(line);
    if (!resolution || current === null) continue;
    const field = (name: string) => new RegExp(`(?:^|,)\\s*${name}: ([^,}]+)`).exec(resolution[1]!)?.[1]?.trim();
    const integrity = field("integrity");
    const tarball = field("tarball");
    // A git or directory package has neither an archive hash nor a registry.
    if (integrity === undefined && tarball === undefined) {
      current = null;
      continue;
    }
    found.push(npmEntry(lockfile, current.name, current.version, tarball === undefined ? { publicRegistry: publicFor(current.name) } : { address: tarball }, integrity));
    current = null;
  }
  return found;
}
