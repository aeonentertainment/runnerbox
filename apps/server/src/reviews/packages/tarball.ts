import { gunzipSync } from "node:zlib";

export const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
export const MAX_FILES = 20_000;
// A file past this is left out, as the reviewer's read_package_file couldn't show it anyway.
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
// A name, from a header, a GNU long name or a pax `path`, past this is refused before it's looked at.
const MAX_NAME_BYTES = 4096;
const MAX_PAX_BYTES = 64 * 1024;
const MAX_PATH = 400;

export type PackageFile = { readonly path: string; readonly bytes: Buffer };
export type Unpacked = { readonly ok: true; readonly files: ReadonlyArray<PackageFile>; readonly skipped: number } | { readonly ok: false; readonly why: string };

const field = (block: Buffer, from: number, length: number) => {
  const raw = block.subarray(from, from + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString("utf8");
};

// Whether a header's checksum holds: the sum of its bytes, counting its own checksum field as spaces.
function checksumHolds(header: Buffer) {
  let sum = 0;
  for (let at = 0; at < 512; at += 1) sum += at >= 148 && at < 156 ? 32 : header[at]!;
  const stored = Number.parseInt(field(header, 148, 8).trim(), 8);
  return stored === sum;
}

// A pax header's records, `<length> <key>=<value>\n` each, or null when one isn't well formed.
function paxRecords(data: Buffer) {
  const records = new Map<string, string>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at);
    // A length is plain digits, as npm reads it; `2.6e1` or ` 26` isn't one.
    const digits = space < 0 ? "" : data.subarray(at, space).toString("latin1");
    const length = /^\d{1,9}$/.test(digits) ? Number(digits) : Number.NaN;
    if (!Number.isSafeInteger(length) || length <= space - at || at + length > data.length || data[at + length - 1] !== 0x0a) return null;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    // npm reads a line break inside a record as the start of another record.
    if (equals <= 0 || record.includes("\n")) return null;
    records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
}

// A path inside the package as npm and Cargo write it: the archive's top directory (`package/` for
// npm, `<name>-<version>/` for a crate) dropped first, as npm's `strip: 1` does, then empty and `.`
// parts tidied away, as writing the file does, so `package/./dist/index.js` and `package//index.js`
// land where npm puts them, and a second copy of a path is caught by the caller. Null for a name npm
// would read differently or not write at all: absolute, with `..`, a backslash, a control character
// (NUL included), a `:`, a leading quote, or a file name ending in a slash.
function installedPath(name: string) {
  // npm strips a drive letter (`c:`) wherever it appears, even on a Mac, so no `:` is read the same way.
  if (name.startsWith("/") || name.endsWith("/") || /[\u0000-\u001f\u007f\\:]/.test(name)) return null;
  const parts = name.split("/").slice(1);
  if (parts.includes("..")) return null;
  const path = parts.filter((part) => part !== "" && part !== ".").join("/");
  return path === "" || path.startsWith('"') ? null : path;
}

// The plain files in a gzipped tar archive, read in memory and never written out as they are. An
// archive that could read two ways, so that the reviewer would see one file while npm or Cargo
// installs another, is refused whole: data after its end, a bad header checksum, an entry of any kind
// but a file, a directory, a pax header or a GNU long name (so no link of either kind), a pax `size`
// other than the entry's own, a path npm would read differently, or the same path twice, as npm
// writes it, with different contents. It unpacks to at most MAX_UNPACKED_BYTES and
// MAX_FILES; past either it's refused.
export function unpack(archive: Uint8Array): Unpacked {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    return { ok: false, why: error instanceof RangeError ? "it unpacks to more than 128 MB" : "its archive isn't a gzipped tar" };
  }
  const refuse = (why: string): Unpacked => ({ ok: false, why: `its archive ${why}, which could read differently from how it's installed` });
  const files = new Map<string, Buffer>();
  // Every file's contents by path, those left out for their size too, so a second copy of a path is
  // compared whatever its size. Paths are folded as a case-insensitive disk, such as a Mac's, merges
  // them (`INDEX.JS`, `index.jſ`), so a copy npm would write over an earlier file there is caught.
  const seen = new Map<string, Buffer>();
  const folded = (path: string) => path.normalize("NFKD").toUpperCase();
  let skipped = 0;
  let longName: string | null = null;
  // The size a pax header gave the next entry, which must be its header's own size, as old node-tar
  // wrote it, so the two can't be read apart.
  let paxSize: number | null = null;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) {
      if (!tar.subarray(at).every((byte) => byte === 0)) return refuse("has data after its end");
      break;
    }
    if (!checksumHolds(header)) return refuse("has a header whose checksum doesn't hold");
    const sizeField = header.subarray(124, 136);
    if ((sizeField[0]! & 0x80) !== 0) return refuse("has an entry too large to read");
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length) return { ok: false, why: "its archive is cut short" };
    const type = String.fromCharCode(header[156]!);
    const data = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      if (size > MAX_NAME_BYTES) return refuse("has a name longer than 4 KB");
      longName = field(data, 0, data.length);
      continue;
    }
    // npm ignores a folder's size and reads what follows as more entries.
    if (type === "5" && size !== 0) return refuse("gives a folder a size");
    if (type === "x") {
      if (size > MAX_PAX_BYTES) return refuse("has a pax header longer than 64 KB");
      const records = paxRecords(data);
      if (records === null) return refuse("has a pax header that isn't well formed");
      const sized = records.get("size");
      if (sized !== undefined) {
        if (!/^\d{1,15}$/.test(sized)) return refuse("sets an entry's size in a pax header that isn't a size");
        paxSize = Number(sized);
      }
      const path = records.get("path");
      if (path !== undefined) {
        if (Buffer.byteLength(path) > MAX_NAME_BYTES) return refuse("has a name longer than 4 KB");
        longName = path;
      }
      continue;
    }
    if (type !== "0" && type !== "\0" && type !== "5") return refuse(`has an entry of type ${JSON.stringify(type)}`);
    if (paxSize !== null && paxSize !== size) return refuse("gives an entry one size in a pax header and another in its own");
    paxSize = null;
    // The prefix field counts only in a POSIX ustar header, exactly as npm reads it; GNU's and others' ignore it.
    const prefix = header.subarray(257, 265).toString("latin1") === "ustar\u000000" ? field(header, 345, 155) : "";
    const name = longName ?? (prefix === "" ? field(header, 0, 100) : `${prefix}/${field(header, 0, 100)}`);
    longName = null;
    if (type === "5") continue;
    const path = installedPath(name);
    if (path === null) return refuse("has a path that isn't plain");
    const earlier = seen.get(folded(path));
    if (earlier !== undefined && !earlier.equals(data)) return refuse(`holds ${path} twice with different contents`);
    seen.set(folded(path), data);
    if (path.length > MAX_PATH || size > MAX_FILE_BYTES) {
      if (earlier === undefined) skipped += 1;
      continue;
    }
    files.set(path, data);
    if (files.size > MAX_FILES) return { ok: false, why: `it holds more than ${MAX_FILES.toLocaleString("en-US")} files` };
  }
  return { ok: true, files: [...files].map(([path, bytes]) => ({ path, bytes })), skipped };
}
