import { sha256Hex } from "./integrity.ts";
import { CRATE_NAME, type LockedPackage, PUBLIC_CRATES, VERSION } from "./lockedPackage.ts";

// The crates in a Cargo.lock: each `[[package]]` with its `name`, `version`, `source` and `checksum`.
// A crate is read only from crates.io, which the source names; a path, git or other registry's
// crate is refused, as is one with no checksum.
export function cargoLock(lockfile: string, body: string): ReadonlyArray<LockedPackage> {
  return body.split(/^\[\[package\]\]\s*$/m).slice(1).flatMap((block) => {
    const field = (name: string) => new RegExp(`^${name} = "([^"]*)"\\s*$`, "m").exec(block)?.[1];
    const name = field("name");
    const version = field("version");
    const source = field("source");
    if (name === undefined || version === undefined || source === undefined) return [];
    const integrity = sha256Hex(field("checksum"));
    const refused = !CRATE_NAME.test(name) || !VERSION.test(version)
      ? "its name or version isn't one crates.io could have"
      : !PUBLIC_CRATES.includes(source)
        ? "the lockfile says it doesn't come from crates.io"
        : integrity === null
          ? "the lockfile has no checksum to check it by"
          : null;
    return [{ ecosystem: "crates", name, version, lockfile, integrity, refused }];
  });
}
