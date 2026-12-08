// The headers Cloudflare's Workers static assets serve for a path under a `_headers` file, worked
// out the way its asset worker does (workers-sdk, asset-worker/src/utils/headers.ts): every rule
// whose path matches the requested one applies in file order; `! Name` deletes the header so far,
// a header's first value replaces Cloudflare's default, and later rules' values are appended to it.
const CLOUDFLARE_DEFAULTS = { "Cache-Control": "public, max-age=0, must-revalidate" };

type Rule = { readonly pattern: RegExp; readonly detach: string[]; readonly set: Array<readonly [string, string]> };

// A path with `*` splats; placeholders aren't used here.
const patternOf = (path: string) => new RegExp(`^${path.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&")).join(".*")}$`);

function rulesOf(file: string) {
  const rules: Rule[] = [];
  for (const line of file.split("\n").filter((line) => line.trim() !== "")) {
    if (!/^\s/.test(line)) {
      rules.push({ pattern: patternOf(line), detach: [], set: [] });
      continue;
    }
    const rule = rules.at(-1);
    if (rule === undefined) throw new Error(`A header line before any path: ${line}`);
    const entry = line.trim();
    if (entry.startsWith("! ")) rule.detach.push(entry.slice(2));
    else rule.set.push([entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1).trim()]);
  }
  return rules;
}

export function servedHeaders(file: string, pathname: string) {
  const headers = new Headers(CLOUDFLARE_DEFAULTS);
  const fromFile = new Set<string>();
  for (const { detach, set } of rulesOf(file).filter(({ pattern }) => pattern.test(pathname))) {
    for (const name of detach) headers.delete(name);
    for (const [name, value] of set) {
      if (fromFile.has(name.toLowerCase())) headers.append(name, value);
      else headers.set(name, value);
      fromFile.add(name.toLowerCase());
    }
  }
  return headers;
}
