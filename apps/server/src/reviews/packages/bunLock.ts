import type { LockedPackage } from "./lockedPackage.ts";
import { npmEntry } from "./npmEntry.ts";

// bun.lock is JSON with trailing commas. They're dropped outside strings, so the rest parses as JSON.
function withoutTrailingCommas(body: string) {
  let out = "";
  let inString = false;
  for (let at = 0; at < body.length; at += 1) {
    const char = body[at]!;
    if (inString) {
      out += char;
      if (char === "\\") out += body[++at] ?? "";
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ",") {
      const next = /\S/.exec(body.slice(at + 1, at + 200))?.[0];
      if (next === "}" || next === "]") continue;
    }
    out += char;
  }
  return out;
}

// The registry packages in a bun.lock: each `packages` entry an npm package is is
// `["name@version", "<registry>", {...}, "<integrity>"]`, with the registry empty for the default one,
// which the repository's own settings decide through `publicFor`. Workspace, git and file packages
// have other shapes, and are left out.
export function bunLock(lockfile: string, body: string, publicFor: (name: string) => boolean): ReadonlyArray<LockedPackage> {
  const parsed: unknown = JSON.parse(withoutTrailingCommas(body));
  if (typeof parsed !== "object" || parsed === null || !("packages" in parsed) || typeof parsed.packages !== "object" || parsed.packages === null) return [];
  return Object.values(parsed.packages).flatMap((value: unknown) => {
    if (!Array.isArray(value) || value.length < 4) return [];
    const [spec, registry, , sri] = value;
    if (typeof spec !== "string" || typeof registry !== "string" || typeof sri !== "string") return [];
    const at = spec.lastIndexOf("@");
    if (at <= 0) return [];
    const name = spec.slice(0, at);
    return [npmEntry(lockfile, name, spec.slice(at + 1), { resolved: registry === "" ? null : registry, publicRegistry: publicFor(name) }, sri)];
  });
}
