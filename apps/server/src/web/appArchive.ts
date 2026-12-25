import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

// The web app's built files as one brotli stream, which is how `runnerbox.js` carries them:
// `files` names each file and its length, in order, and `data` is their bytes end to end,
// compressed, in base64. One stream over all of them compresses far better than each alone.
export type AppArchive = { readonly files: ReadonlyArray<readonly [string, number]>; readonly data: string };

// Every file under `dir`, by its path relative to it with `/` between parts, sorted.
export async function readAppDir(dir: string) {
  const files = new Map<string, Uint8Array>();
  const walk = async (at: string): Promise<void> => {
    for (const entry of (await readdir(at, { withFileTypes: true })).toSorted((a, b) => a.name.localeCompare(b.name))) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.set(relative(dir, path).split(sep).join("/"), await readFile(path));
    }
  };
  await walk(dir);
  return files;
}

export function packApp(files: ReadonlyMap<string, Uint8Array>): AppArchive {
  const all = Buffer.concat([...files.values()]);
  const compressed = brotliCompressSync(all, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: all.length } });
  return { files: [...files].map(([path, bytes]) => [path, bytes.length] as const), data: compressed.toString("base64") };
}

export function unpackApp(archive: AppArchive) {
  const all = brotliDecompressSync(Buffer.from(archive.data, "base64"));
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  for (const [path, length] of archive.files) {
    files.set(path, all.subarray(offset, offset + length));
    offset += length;
  }
  if (offset !== all.length) throw new Error("The app's archive doesn't match its list of files.");
  return files;
}
