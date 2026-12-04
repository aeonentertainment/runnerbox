import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

// The sha256 a release lists for one of its files, in `<file>.sha256` as `sha256sum` writes it,
// checked against the file itself. Throws when they differ or the list names another file.
export function checkedSha256(path: string) {
  const name = basename(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const listed = new RegExp(`^([0-9a-f]{64})\\s+\\*?${name}\\s*$`, "m").exec(readFileSync(`${path}.sha256`, "utf8"))?.[1];
  const actual = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (listed !== actual) throw new Error(`${basename(path)} doesn't match ${basename(path)}.sha256.`);
  return actual;
}
