// The registry settings in a pnpm-workspace.yaml, where pnpm 10 keeps them: `registry: <url>` and a
// `registries:` map of scope (or `default`) to address, as a block of indented lines or in braces.
// By scope, "" for the default. Null when either key is there in a shape this doesn't read, so a
// file runnerbox doesn't understand is never taken to leave everything to the public registry.
export function workspaceRegistries(body: string): Map<string, string> | null {
  const registries = new Map<string, string>();
  const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  const set = (key: string, value: string) => registries.set(key === "default" ? "" : key, value);
  const lines = body.split(/\r?\n/).map((line) => line.replace(/\s+#.*$/, ""));
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const single = /^registry:\s*(\S.*)$/.exec(line);
    if (single) {
      set("", unquote(single[1]!));
      continue;
    }
    const map = /^registries:\s*(.*)$/.exec(line);
    if (!map) {
      if (/^\s*["']?registr(y|ies)["']?\s*:/.test(line) && !/^\s/.test(line)) return null;
      continue;
    }
    const inline = map[1]!.trim();
    if (inline.startsWith("{")) {
      if (!inline.endsWith("}")) return null;
      for (const pair of inline.slice(1, -1).split(",").filter((part) => part.trim() !== "")) {
        const colon = pair.search(/:\s/);
        if (colon < 0) return null;
        set(unquote(pair.slice(0, colon)), unquote(pair.slice(colon + 1)));
      }
      continue;
    }
    if (inline !== "") return null;
    for (at += 1; at < lines.length && (/^\s+\S/.test(lines[at]!) || lines[at]!.trim() === ""); at += 1) {
      const entry = lines[at]!.trim();
      if (entry === "") continue;
      const colon = entry.search(/:\s/);
      if (colon < 0) return null;
      set(unquote(entry.slice(0, colon)), unquote(entry.slice(colon + 1)));
    }
    at -= 1;
  }
  return registries;
}
