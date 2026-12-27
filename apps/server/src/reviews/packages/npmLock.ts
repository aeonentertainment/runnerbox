import type { LockedPackage } from "./lockedPackage.ts";
import { npmEntry } from "./npmEntry.ts";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

// The packages in npm's package-lock.json or npm-shrinkwrap.json: `packages`, keyed by install path,
// in versions 2 and 3, else the nested `dependencies` of version 1. A linked workspace package, or
// one with no `resolved` address, isn't a registry package, so it's left out.
export function npmLock(lockfile: string, body: string): ReadonlyArray<LockedPackage> {
  const parsed: unknown = JSON.parse(body);
  if (!isRecord(parsed)) return [];
  const entry = (name: string, value: Record<string, unknown>) => {
    const version = text(value.version);
    const resolved = text(value.resolved);
    return value.link === true || version === undefined || resolved === undefined ? [] : [npmEntry(lockfile, name, version, { resolved, publicRegistry: false }, text(value.integrity))];
  };
  if (isRecord(parsed.packages)) {
    return Object.entries(parsed.packages).flatMap(([path, value]) => {
      const at = path.lastIndexOf("node_modules/");
      if (at < 0 || !isRecord(value)) return [];
      return entry(text(value.name) ?? path.slice(at + "node_modules/".length), value);
    });
  }
  const nested = (dependencies: unknown): ReadonlyArray<LockedPackage> =>
    isRecord(dependencies) ? Object.entries(dependencies).flatMap(([name, value]) => (isRecord(value) ? [...entry(name, value), ...nested(value.dependencies)] : [])) : [];
  return nested(parsed.dependencies);
}
