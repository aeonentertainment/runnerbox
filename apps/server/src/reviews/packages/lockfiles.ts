import { posix } from "node:path";
import { entriesNamed, readText } from "../gitObjects.ts";
import { bunLock } from "./bunLock.ts";
import { cargoLock } from "./cargoLock.ts";
import type { LockedPackage } from "./lockedPackage.ts";
import { npmLock } from "./npmLock.ts";
import { pnpmLock } from "./pnpmLock.ts";
import { publicRegistryFor, type RepositorySettings } from "./registrySettings.ts";
import { yarnLock } from "./yarnLock.ts";

const READERS = {
  "package-lock.json": (path: string, body: string) => npmLock(path, body),
  "npm-shrinkwrap.json": (path: string, body: string) => npmLock(path, body),
  "yarn.lock": (path: string, body: string) => yarnLock(path, body),
  "pnpm-lock.yaml": (path: string, body: string, settings: RepositorySettings) => pnpmLock(path, body, publicRegistryFor(settings, false)),
  "bun.lock": (path: string, body: string, settings: RepositorySettings) => bunLock(path, body, publicRegistryFor(settings, true)),
  "Cargo.lock": (path: string, body: string) => cargoLock(path, body),
} as const;
const isLockfile = (name: string): name is keyof typeof READERS => name in READERS;
const SETTINGS = [".npmrc", "pnpm-workspace.yaml", "bunfig.toml"] as const;
const MAX_LOCKFILE_BYTES = 32 * 1024 * 1024;
const MAX_SETTINGS_CHARS = 256 * 1024;
const MAX_LOCKFILES = 50;
const MAX_MANIFESTS = 200;

export type Lockfiles = { readonly packages: ReadonlyArray<LockedPackage>; readonly read: ReadonlyArray<string>; readonly unread: ReadonlyArray<string> };

// Every package the lockfiles at one commit pin, the lockfiles read, and those that couldn't be: too
// big, cut short, not what their name says, or bun's binary one. Lockfiles under node_modules are
// someone else's, so they're skipped. pnpm and bun record no address for a package from the
// registry they were set up with, so the repository's settings at its root and beside the lockfile
// decide (registrySettings.ts), with the scopes its own package.json files publish under, and
// `owner`'s, kept from the public registry.
export async function readLockfiles(dir: string, commit: string, owner: string, signal?: AbortSignal): Promise<Lockfiles> {
  const listed = await entriesNamed(dir, commit, [...Object.keys(READERS), "bun.lockb", ...SETTINGS, "package.json"], signal);
  if (!listed.ok) return { packages: [], read: [], unread: [] };
  const entries = listed.value.entries.filter((entry) => !entry.path.split("/").includes("node_modules"));
  const text = async (path: string, maxChars: number, maxBytes: number) => {
    const found = await readText(dir, commit, path, maxChars, signal, maxBytes);
    return found.ok && !found.value.cut ? found.value.text : null;
  };
  // A setting file that's there as anything but a plain file, as a link is, counts as unreadable.
  const settingsAt = async (name: string, folders: ReadonlyArray<string>) =>
    Promise.all(
      [...new Set(folders)].flatMap((folder) => {
        const path = folder === "." ? name : `${folder}/${name}`;
        const entry = entries.find((each) => each.path === path);
        return entry === undefined ? [] : [entry.file ? text(path, MAX_SETTINGS_CHARS, MAX_SETTINGS_CHARS) : Promise.resolve(null)];
      }),
    );
  const manifests = await Promise.all(entries.filter((entry) => entry.file && posix.basename(entry.path) === "package.json").slice(0, MAX_MANIFESTS).map((entry) => text(entry.path, MAX_SETTINGS_CHARS, MAX_SETTINGS_CHARS)));
  const ownScopes = new Set([`@${owner.toLowerCase()}`]);
  for (const manifest of manifests) {
    const name = manifest === null ? null : /"name"\s*:\s*"(@[^/"]+)\//.exec(manifest)?.[1];
    if (name) ownScopes.add(name.toLowerCase());
  }
  const packages: LockedPackage[] = [];
  const read: string[] = [];
  const unread: string[] = [];
  for (const { path, file } of entries) {
    const name = posix.basename(path);
    if (name === "bun.lockb") {
      unread.push(path);
      continue;
    }
    if (!isLockfile(name) || read.length + unread.length >= MAX_LOCKFILES) continue;
    const folders = [".", posix.dirname(path)];
    const settings: RepositorySettings = { npmrc: await settingsAt(".npmrc", folders), pnpmWorkspace: await settingsAt("pnpm-workspace.yaml", folders), bunfig: await settingsAt("bunfig.toml", folders), ownScopes };
    const body = file ? await text(path, MAX_LOCKFILE_BYTES, MAX_LOCKFILE_BYTES) : null;
    try {
      if (body === null) throw new Error("unreadable");
      packages.push(...READERS[name](path, body, settings));
      read.push(path);
    } catch {
      unread.push(path);
    }
  }
  return { packages, read, unread };
}
