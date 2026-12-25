import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// runnerbox's base image, whose Dockerfile ships with each release and which `up` keeps built in
// the VM. The two images on it, runnerbox-base-docker and runnerbox-dev, aren't kept yet.
export const BASE_NAME = "runnerbox-base";
export const NOT_KEPT = ["runnerbox-base-docker", "runnerbox-dev"] as const;
// Folders under image/ that belong to those, not to the base.
const OTHER_DIRS = ["docker/", "dev/"];

// The base's build context: each file's text and whether it's executable, by its path in it.
export type BaseFiles = Readonly<Record<string, { readonly text: string; readonly executable: boolean }>>;

// The labels on a base `up` built: the hash of its files, and the install that built it.
export const HASH_LABEL = "io.runnerbox.base";
export const INSTALL_LABEL = "io.runnerbox.base.install";

// Reads the base's files from `root`, the repository's image/ folder, without the other images' folders.
export async function readBaseFiles(root: string): Promise<BaseFiles> {
  const files: Record<string, { text: string; executable: boolean }> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(root, join(entry.parentPath, entry.name));
    if (OTHER_DIRS.some((dir) => path.startsWith(dir))) continue;
    const full = join(entry.parentPath, entry.name);
    files[path] = { text: await readFile(full, "utf8"), executable: ((await stat(full)).mode & 0o111) !== 0 };
  }
  return files;
}

// The release's own files, which the build writes into runnerbox.js; a checkout reads its image/ folder.
declare const RUNNERBOX_BASE_FILES: BaseFiles | undefined;
export const baseFiles = (): Promise<BaseFiles> =>
  typeof RUNNERBOX_BASE_FILES === "object" ? Promise.resolve(RUNNERBOX_BASE_FILES) : readBaseFiles(fileURLToPath(new URL("../../image", import.meta.url)));

// The hash of the base's files, which names its tag and fills its label.
export function baseHash(files: BaseFiles) {
  const hash = createHash("sha256");
  for (const path of Object.keys(files).sort()) hash.update(`\0${path}\0${files[path]?.executable ? "x" : "-"}\0${files[path]?.text ?? ""}`);
  return hash.digest("hex");
}

// Which of runnerbox's images an image reference or a Dockerfile names, by name or at :latest.
// Another tag of one is someone else's image.
// Any reference to runnerbox-base, by name or by tag. It's only ever built in the VM, never
// pulled: a registry's image of that name would be someone else's.
export const isBaseReference = (reference: string) => reference === BASE_NAME || reference.startsWith(`${BASE_NAME}:`);

const IMAGES = [BASE_NAME, ...NOT_KEPT] as const;
export function imagesNamed(text: string) {
  return IMAGES.filter((name) => new RegExp(`(?<![\\w./:-])${name}(?::latest)?(?![\\w./:-])`).test(text));
}

// A context's hash with the base's under it, so it rebuilds on a new base. With no base of
// runnerbox's under it, the context's own hash is unchanged, so its tag stays what it was.
export function withBase(own: string, base: string | null) {
  return base === null ? own : createHash("sha256").update(own).update(`\0${base}`).digest("hex");
}
