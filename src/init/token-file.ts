import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

// Writes the token owner-only. A new file is made with mode 600 and then moved into place, so the
// token never sits in a file someone else could read, even one that was there before.
export async function storeToken(path: string, token: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const fresh = `${path}.new`;
  await rm(fresh, { force: true });
  await writeFile(fresh, `${token}\n`, { mode: 0o600, flag: "wx" });
  await rename(fresh, path);
}
