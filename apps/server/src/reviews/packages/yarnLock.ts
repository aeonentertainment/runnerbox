import type { LockedPackage } from "./lockedPackage.ts";
import { npmEntry } from "./npmEntry.ts";

const unquote = (value: string) => value.trim().replace(/^"(.*)"$/, "$1");
// The name in a spec such as `@babel/core@^7.0.0` or `lodash@npm:^4`: everything before its last `@`
// past the first character, so a scope's own `@` stays.
const nameOf = (spec: string) => {
  const at = spec.lastIndexOf("@");
  return at > 0 ? spec.slice(0, at) : spec;
};

// The packages in a yarn.lock. Yarn 1's blocks give each one's `version`, `resolved` address and
// `integrity`. Yarn 2 and later hash Yarn's own cached copy, not the registry's archive, so nothing in
// them can check what the registry sends: their packages are listed as refused, saying so.
export function yarnLock(lockfile: string, body: string): ReadonlyArray<LockedPackage> {
  const lines = body.split("\n");
  if (lines.some((line) => line.startsWith("__metadata:"))) {
    return lines.flatMap((line) => {
      const match = /^ {2}resolution: "?(@?[^@"]+)@npm:([^"]+)"?$/.exec(line);
      return match ? [{ ...npmEntry(lockfile, match[1]!, match[2]!, { resolved: null, publicRegistry: true }, null), refused: "Yarn 2 and later lockfiles hash Yarn's own cache, which can't check the registry's archive" }] : [];
    });
  }
  const found: LockedPackage[] = [];
  let name: string | null = null;
  let fields: Record<string, string> = {};
  const close = () => {
    if (name !== null && fields.version !== undefined && fields.resolved !== undefined) found.push(npmEntry(lockfile, name, fields.version, { resolved: fields.resolved, publicRegistry: false }, fields.integrity));
    name = null;
    fields = {};
  };
  for (const line of lines) {
    if (/^\S.*:$/.test(line) && !line.startsWith("#")) {
      close();
      name = nameOf(unquote(line.slice(0, -1).split(",")[0] ?? ""));
      continue;
    }
    const field = /^ {2}(version|resolved|integrity) (.+)$/.exec(line);
    if (field && name !== null) fields[field[1]!] = unquote(field[2]!);
  }
  close();
  return found;
}
