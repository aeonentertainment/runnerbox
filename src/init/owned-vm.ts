import { join } from "node:path";
import { fileExists } from "./file-exists.ts";
import type { InitPaths } from "./init-paths.ts";
import { type Made, readMade } from "./made.ts";

// The VM init's record says it made or began making, or null. One it launched create.sh for
// counts only if create.sh got past its check for something already there and left its marker.
export async function ownedVm(paths: InitPaths): Promise<NonNullable<Made["vm"]> | null> {
  const { vm } = await readMade(paths.made);
  if (!vm) return null;
  if (vm.state !== "launched") return vm;
  return (await fileExists(join(paths.vmDir, "started"))) ? { ...vm, state: "creating" } : null;
}
