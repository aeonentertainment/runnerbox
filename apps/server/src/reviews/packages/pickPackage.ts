import type { Lockfiles } from "./lockfiles.ts";
import type { Ecosystem, LockedPackage } from "./lockedPackage.ts";

export type PackageAsk = { readonly name: string; readonly version?: string | undefined; readonly ecosystem?: Ecosystem | undefined };
export type Picked = { readonly ok: true; readonly locked: LockedPackage } | { readonly ok: false; readonly why: string };

// The one locked package the reviewer asked for. The version is always one a lockfile pins: the
// reviewer may only choose among those, when a name is pinned at more than one. A package that can't
// be read says why, in words the reviewer can act on.
export function pickPackage(lockfiles: Lockfiles, ask: PackageAsk): Picked {
  const named = lockfiles.packages.filter((each) => each.name === ask.name && (ask.ecosystem === undefined || each.ecosystem === ask.ecosystem));
  if (named.length === 0) {
    const looked = lockfiles.read.length === 0 ? "No lockfile at the head commit could be read" : `It isn't in ${lockfiles.read.join(", ")}`;
    const skipped = lockfiles.unread.length === 0 ? "" : ` (${lockfiles.unread.join(", ")} couldn't be read)`;
    return { ok: false, why: `${ask.name} isn't pinned by a lockfile here, so there's no version to read. ${looked}${skipped}.` };
  }
  const ecosystems = [...new Set(named.map((each) => each.ecosystem))];
  if (ecosystems.length > 1) return { ok: false, why: `${ask.name} is both an npm package and a crate here. Name one with ecosystem.` };
  const versions = [...new Set(named.map((each) => each.version))];
  if (ask.version !== undefined && !versions.includes(ask.version)) return { ok: false, why: `${ask.name} is pinned at ${versions.join(", ")}, not ${ask.version}.` };
  if (ask.version === undefined && versions.length > 1) return { ok: false, why: `${ask.name} is pinned at ${versions.length} versions: ${versions.join(", ")}. Name one with version.` };
  const version = ask.version ?? versions[0]!;
  const candidates = named.filter((each) => each.version === version);
  const readable = candidates.find((each) => each.refused === null);
  if (readable !== undefined) return { ok: true, locked: readable };
  return { ok: false, why: `${ask.name} ${version} can't be read: ${candidates[0]!.refused}.` };
}
