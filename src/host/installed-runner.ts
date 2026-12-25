import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Tool } from "../image/tool-probe.ts";

// The runner a host install unpacks for each job, as a tool for the live state file. Setup puts
// the archive this build pins, but one from an older setup stays until setup runs again, so the
// version is known only when the archive's checksum is the pinned one.
export async function installedRunner(archive: string, pinned: { version: string; sha256: string }): Promise<Tool> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
  } catch {
    return { name: "runner", version: null };
  }
  return { name: "runner", version: hash.digest("hex") === pinned.sha256 ? pinned.version : null };
}
