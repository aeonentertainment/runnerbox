import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { InitPaths } from "./init-paths.ts";
import { type Made, readMade } from "./made.ts";

// The VM init's record says it made or began making, or null. One it launched create.sh for
// counts only if that very run got past its check for something already there: the marker it left
// holds the launch ID init passed it, which a run by hand doesn't have.
export async function ownedVm(paths: InitPaths): Promise<NonNullable<Made["vm"]> | null> {
  const { vm } = await readMade(paths.made);
  if (!vm) return null;
  if (vm.state !== "launched") return vm;
  const marker = await readFile(join(paths.vmDir, "started"), "utf8").catch(() => null);
  return marker?.trim() === vm.launch ? { ...vm, state: "creating" } : null;
}
