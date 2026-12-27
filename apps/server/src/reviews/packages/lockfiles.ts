import { posix } from "node:path";
import { entriesNamed, readText } from "../gitObjects.ts";
import { bunLock } from "./bunLock.ts";
import { cargoLock } from "./cargoLock.ts";
import type { LockedPackage } from "./lockedPackage.ts";
import { npmLock } from "./npmLock.ts";
import { publicRegistryFor } from "./npmrc.ts";
import { pnpmLock } from "./pnpmLock.ts";
import { yarnLock } from "./yarnLock.ts";

const READERS = {
  "package-lock.json": (path: string, body: string) => npmLock(path, body),
  "npm-shrinkwrap.json": (path: string, body: string) => npmLock(path, body),
  "yarn.lock": (path: string, body: string) => yarnLock(path, body),
  "pnpm-lock.yaml": (path: string, body: string, publicFor: (name: string) => boolean) => pnpmLock(path, body, publicFor),
  "bun.lock": (path: string, body: string, publicFor: (name: string) => boolean) => bunLock(path, body, publicFor),
  "Cargo.lock": (path: string, body: string) => cargoLock(path, body),
} as const;
const isLockfile = (name: string): name is keyof typeof READERS => name in READERS;
const SETTINGS = [".npmrc", "bunfig.toml"];
const MAX_LOCKFILE_BYTES = 32 * 1024 * 1024;
const MAX_LOCKFILES = 50;

export type Lockfiles = { readonly packages: ReadonlyArray<LockedPackage>; readonly read: ReadonlyArray<string>; readonly unread: ReadonlyArray<string> };

// Every package the lockfiles at one commit pin, the lockfiles read, and those that couldn't be: too
// big, cut short, not what their name says, or bun's binary one. Lockfiles under node_modules are
// someone else's, so they're skipped. pnpm and bun record no address for a package from the
// registry they were set up with, so the repository's .npmrc at its root and beside the lockfile
// decide whether that's the public one, and a bunfig.toml that names any registry keeps bun's from it.
export async function readLockfiles(dir: string, commit: string, signal?: AbortSignal): Promise<Lockfiles> {
  const listed = await entriesNamed(dir, commit, [...Object.keys(READERS), "bun.lockb", ...SETTINGS], signal);
  if (!listed.ok) return { packages: [], read: [], unread: [] };
  const files = listed.value.entries.filter((entry) => entry.file && !entry.path.split("/").includes("node_modules"));
  const text = async (path: string) => {
    const found = await readText(dir, commit, path, MAX_LOCKFILE_BYTES, signal, MAX_LOCKFILE_BYTES);
    return found.ok && !found.value.cut ? found.value.text : null;
  };
  const settingsIn = async (folder: string, name: string) => (files.some((file) => file.path === (folder === "." ? name : `${folder}/${name}`)) ? text(folder === "." ? name : `${folder}/${name}`) : null);
  const packages: LockedPackage[] = [];
  const read: string[] = [];
  const unread: string[] = [];
  for (const { path } of files.slice(0, MAX_LOCKFILES * 3)) {
    const name = posix.basename(path);
    if (name === "bun.lockb") {
      unread.push(path);
      continue;
    }
    if (!isLockfile(name) || read.length + unread.length >= MAX_LOCKFILES) continue;
    const body = await text(path);
    const folder = posix.dirname(path);
    const npmrcs = (await Promise.all([settingsIn(".", ".npmrc"), folder === "." ? null : settingsIn(folder, ".npmrc")])).filter((each) => each !== null);
    const bunfigs = (await Promise.all([settingsIn(".", "bunfig.toml"), folder === "." ? null : settingsIn(folder, "bunfig.toml")])).filter((each) => each !== null);
    const fromNpmrc = publicRegistryFor(npmrcs);
    const publicFor = name === "bun.lock" && bunfigs.some((each) => /registry/i.test(each)) ? () => false : fromNpmrc;
    try {
      if (body === null) throw new Error("unreadable");
      packages.push(...READERS[name](path, body, publicFor));
      read.push(path);
    } catch {
      unread.push(path);
    }
  }
  return { packages, read, unread };
}
