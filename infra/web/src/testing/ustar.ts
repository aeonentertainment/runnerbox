import { gzipSync } from "node:zlib";

// A gzipped ustar archive built byte by byte, so tests can make the entries any tar would write,
// and some no well-behaved one would, without depending on the tar installed. `type` is the ustar
// type flag: "0" a file, "5" a directory, "1" a hard link, "2" a symlink.
export type TestEntry = { readonly name: string; readonly type?: string; readonly data?: string | Buffer; readonly link?: string };

export function ustar(entries: ReadonlyArray<TestEntry>) {
  const blocks = entries.flatMap(({ name, type = "0", data = "", link = "" }) => {
    const body = Buffer.from(data);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write(type, 156);
    header.write(link, 157, 100);
    header.write("ustar\0" + "00", 257);
    header.fill(" ", 148, 156);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    return [header, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
