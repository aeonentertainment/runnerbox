import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

// A tar entry as a package archive holds it: a 512-byte ustar header, then its data padded to 512
// bytes. `type` is tar's: "0" a file, "1" a hard link, "2" a symbolic link, "3" a device.
export function tarEntry(name: string, body: string, type = "0", linkTo = "") {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write("0000644\0", 100);
  header.write(`${Buffer.byteLength(body).toString(8).padStart(11, "0")}\0`, 124);
  header.write(type, 156);
  header.write(linkTo, 157, 100);
  header.write("ustar\u000000", 257);
  header.fill(" ", 148, 156);
  header.write(`${[...header].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  const data = Buffer.from(body);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

// A gzipped tar of `entries`, as a registry serves a package.
export const packageArchive = (...entries: ReadonlyArray<Buffer>) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

// A lockfile's integrity string for `bytes`.
export const integrityOf = (bytes: Uint8Array) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
