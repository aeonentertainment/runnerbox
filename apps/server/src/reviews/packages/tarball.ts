import { gunzipSync } from "node:zlib";

export const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
export const MAX_FILES = 20_000;
// A file past this is left out, as the reviewer's read_file couldn't show it anyway.
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PATH = 400;

export type PackageFile = { readonly path: string; readonly bytes: Buffer };
export type Unpacked = { readonly ok: true; readonly files: ReadonlyArray<PackageFile>; readonly skipped: number } | { readonly ok: false; readonly why: string };

const field = (block: Buffer, from: number, length: number) => {
  const raw = block.subarray(from, from + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString("utf8");
};

// A path inside the package, without the archive's top directory (`package/` for npm,
// `<name>-<version>/` for a crate), or null for one that could point outside it or can't be shown
// as a plain path: absolute, with `.` or `..`, a backslash, or a control character.
function insidePath(name: string) {
  if (name.startsWith("/")) return null;
  const parts = name.split("/").slice(1).filter((part, index, all) => part !== "" || index < all.length - 1);
  if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) return null;
  const path = parts.join("/");
  return path.length <= MAX_PATH && !/[\u0000-\u001f\u007f]/.test(path) ? path : null;
}

// The plain files in a gzipped tar archive, read in memory and never written out as they are. Only
// regular files are kept: links, devices and directories are dropped, so nothing can point outside
// the package. It unpacks to at most MAX_UNPACKED_BYTES and MAX_FILES; past either it's refused.
export function unpack(archive: Uint8Array): Unpacked {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    return { ok: false, why: error instanceof RangeError ? "it unpacks to more than 128 MB" : "its archive isn't a gzipped tar" };
  }
  const files = new Map<string, Buffer>();
  let skipped = 0;
  let longName: string | null = null;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const sizeField = header.subarray(124, 136);
    // GNU's base-256 size is only for entries past 8 GB, which no package this size holds.
    if ((sizeField[0]! & 0x80) !== 0) return { ok: false, why: "its archive has an entry too large to read" };
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length) return { ok: false, why: "its archive is cut short" };
    const type = String.fromCharCode(header[156]!);
    const data = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = field(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      // Pax records are `<length> <key>=<value>\n`; only a `path` matters here.
      longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString("utf8"))?.[1] ?? longName;
      continue;
    }
    const prefix = header.subarray(257, 262).toString("latin1") === "ustar" ? field(header, 345, 155) : "";
    const name = longName ?? (prefix === "" ? field(header, 0, 100) : `${prefix}/${field(header, 0, 100)}`);
    longName = null;
    if (type !== "0" && type !== "\0") continue;
    const path = insidePath(name);
    if (path === null || size > MAX_FILE_BYTES) {
      skipped += 1;
      continue;
    }
    files.set(path, data);
    if (files.size > MAX_FILES) return { ok: false, why: `it holds more than ${MAX_FILES.toLocaleString("en-US")} files` };
  }
  return { ok: true, files: [...files].map(([path, bytes]) => ({ path, bytes })), skipped };
}
