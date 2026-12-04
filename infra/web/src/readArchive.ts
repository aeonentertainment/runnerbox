import { gunzipSync } from "node:zlib";

export type ArchiveEntry = { readonly name: string; readonly kind: "file" | "directory"; readonly data: Buffer };

// Far above the bundle (about 3 MB in a dozen files), so a real one never comes near, and an
// archive that would expand without limit is refused before it's unpacked.
export const LIMITS = { bytes: 64 * 1024 * 1024, entries: 1000 };

const BLOCK = 512;
const text = (header: Buffer, start: number, length: number) => {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
};
const octal = (header: Buffer, start: number, length: number) => {
  const field = text(header, start, length).trim();
  return /^[0-7]+$/.test(field) ? Number.parseInt(field, 8) : Number.NaN;
};

// Reads a gzipped ustar archive in memory, as the release workflow writes it, without `tar`, so
// what's allowed doesn't depend on which tar is installed. Only plain files and directories are
// read; a link, device, or any extended header is refused, as is a header whose checksum is wrong.
export function readArchive(gzipped: Buffer, limits = LIMITS): ReadonlyArray<ArchiveEntry> {
  let tar: Buffer;
  try {
    tar = gunzipSync(gzipped, { maxOutputLength: limits.bytes });
  } catch (cause) {
    throw new Error(`The archive isn't gzip, or unpacks to more than ${limits.bytes} bytes.`, { cause });
  }
  const entries: ArchiveEntry[] = [];
  for (let offset = 0; offset + BLOCK <= tar.length; ) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) return entries;
    if (entries.length === limits.entries) throw new Error(`The archive holds more than ${limits.entries} entries.`);
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (octal(header, 148, 8) !== sum) throw new Error(`The archive's header at byte ${offset} is damaged.`);
    if (text(header, 257, 5) !== "ustar") throw new Error("The archive isn't ustar.");
    const prefix = text(header, 345, 155);
    const name = prefix === "" ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const kind = type === "0" || type === "\0" ? "file" : type === "5" ? "directory" : null;
    if (kind === null) throw new Error(`The archive holds "${name}", which isn't a plain file or directory (type ${JSON.stringify(type)}).`);
    if (!Number.isSafeInteger(size) || offset + BLOCK + size > tar.length) throw new Error(`The archive's entry "${name}" has a bad size.`);
    entries.push({ name, kind, data: tar.subarray(offset + BLOCK, offset + BLOCK + size) });
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new Error("The archive ends without its end marker.");
}
