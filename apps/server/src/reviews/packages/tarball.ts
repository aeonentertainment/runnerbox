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
    const length = space < 0 ? Number.NaN : Number(data.subarray(at, space).toString("latin1"));
    if (!Number.isSafeInteger(length) || length <= space - at || at + length > data.length || data[at + length - 1] !== 0x0a) return null;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals <= 0) return null;
    records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
}

// A path inside the package, without the archive's top directory (`package/` for npm,
// `<name>-<version>/` for a crate), or null for one that could point outside it or can't be shown
// as a plain path: absolute, with `.` or `..`, a backslash, a control character, or a leading quote.
function insidePath(name: string) {
  if (name.startsWith("/")) return null;
  const parts = name.split("/").slice(1).filter((part, index, all) => part !== "" || index < all.length - 1);
  if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\\"))) return null;
  const path = parts.join("/");
  return path.length <= MAX_PATH && !/[\u0000-\u001f\u007f]/.test(path) && !path.startsWith('"') ? path : null;
}

// The plain files in a gzipped tar archive, read in memory and never written out as they are. An
// archive that could read two ways, so that the reviewer would see one file while npm or Cargo
// installs another, is refused whole: data after its end, a bad header checksum, an entry of any kind
// but a file, a directory, a pax header or a GNU long name (so no link of either kind), a pax `size`,
// or the same path twice with different contents. It unpacks to at most MAX_UNPACKED_BYTES and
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
  let skipped = 0;
  let longName: string | null = null;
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
    if (type === "x") {
      if (size > MAX_PAX_BYTES) return refuse("has a pax header longer than 64 KB");
      const records = paxRecords(data);
      if (records === null) return refuse("has a pax header that isn't well formed");
      if (records.has("size")) return refuse("sets an entry's size in a pax header");
      const path = records.get("path");
      if (path !== undefined) {
        if (Buffer.byteLength(path) > MAX_NAME_BYTES) return refuse("has a name longer than 4 KB");
        longName = path;
      }
      continue;
    }
    if (type !== "0" && type !== "\0" && type !== "5") return refuse(`has an entry of type ${JSON.stringify(type)}`);
    const prefix = header.subarray(257, 262).toString("latin1") === "ustar" ? field(header, 345, 155) : "";
    const name = longName ?? (prefix === "" ? field(header, 0, 100) : `${prefix}/${field(header, 0, 100)}`);
    longName = null;
    if (type === "5") continue;
    const path = insidePath(name);
    if (path === null || size > MAX_FILE_BYTES) {
      skipped += 1;
      continue;
    }
    const earlier = files.get(path);
    if (earlier !== undefined && !earlier.equals(data)) return refuse(`holds ${path} twice with different contents`);
    files.set(path, data);
    if (files.size > MAX_FILES) return { ok: false, why: `it holds more than ${MAX_FILES.toLocaleString("en-US")} files` };
  }
  return { ok: true, files: [...files].map(([path, bytes]) => ({ path, bytes })), skipped };
}
