import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Tool } from "../image/tool-probe.ts";

type Pins = { readonly version: string; readonly sha256: string; readonly earlier: Readonly<Record<string, string>> };

// The runner a host install unpacks for each job, as a tool for the live state file. Setup puts
// the archive this build pins, but one from an older setup stays until setup runs again, so the
// version is read from the archive's checksum: this build's pin, an earlier one, or null for one
// no pin knows. `pinned` says which this build installs, so a client can tell it's behind.
export async function installedRunner(archive: string, pins: Pins): Promise<Tool> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
  } catch {
    return { name: "runner", version: null, pinned: pins.version };
  }
  const sha256 = hash.digest("hex");
  const known = sha256 === pins.sha256 ? pins.version : Object.entries(pins.earlier).find(([, earlier]) => earlier === sha256)?.[0];
  return { name: "runner", version: known ?? null, pinned: pins.version };
}
