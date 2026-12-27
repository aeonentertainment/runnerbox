import { isMap, isScalar, parseDocument } from "yaml";
import type { RegistrySetting } from "./npmrc.ts";

const SCOPE = /^@[a-z0-9][a-z0-9._~-]*$/;
const text = (node: unknown) => (isScalar(node) && typeof node.value === "string" ? node.value : null);

// The registry settings in a pnpm-workspace.yaml, where pnpm 10 keeps them, or null unless they're
// in the one plain form runnerbox understands completely, so anything else falls through to private:
// `registry: <address>`, and `registries:` as a map of `default` or `@scope` to an address. Any other
// top-level key mentioning a registry, another shape under these (an address-first form, a merge,
// a list), or YAML that doesn't parse cleanly makes the whole file not understood.
export function workspaceRegistries(body: string): ReadonlyArray<RegistrySetting> | null {
  // A merge key stays a key, so it's refused; an alias isn't plain text, so it's refused too.
  const document = parseDocument(body, { merge: false, uniqueKeys: true });
  if (document.errors.length > 0) return null;
  const root = document.contents;
  if (root === null) return [];
  if (!isMap(root)) return null;
  const settings: RegistrySetting[] = [];
  for (const pair of root.items) {
    const key = text(pair.key);
    if (key === null) return null;
    if (!/registr/i.test(key)) continue;
    if (key === "registry") {
      const address = text(pair.value);
      if (address === null) return null;
      settings.push(["", address]);
      continue;
    }
    if (key !== "registries" || !isMap(pair.value)) return null;
    for (const entry of pair.value.items) {
      const scope = text(entry.key);
      const address = text(entry.value);
      if (scope === null || address === null || (scope !== "default" && !SCOPE.test(scope))) return null;
      settings.push([scope === "default" ? "" : scope, address]);
    }
  }
  return settings;
}
