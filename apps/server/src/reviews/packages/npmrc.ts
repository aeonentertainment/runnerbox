// The registry settings in one .npmrc, read the way npm reads it (its `ini` format): `key=value`
// lines, `;` and `#` starting a comment at a line's start or after a space, either side quoted or
// not, `[section]` lines ignored. Only `registry` and `@scope:registry` matter here, by scope ("" for
// the default). Null when a line is neither a setting, a comment nor a section, so a file runnerbox
// doesn't understand is never taken to leave everything to the public registry.
export function npmrcRegistries(body: string): Map<string, string> | null {
  const registries = new Map<string, string>();
  const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)[;#].*$/, "").trim();
    if (line === "" || /^\[.*\]$/.test(line)) continue;
    const at = line.indexOf("=");
    if (at <= 0) return null;
    const key = unquote(line.slice(0, at));
    const match = /^(@[^:\s]+:)?registry$/.exec(key);
    if (match) registries.set(match[1]?.slice(0, -1) ?? "", unquote(line.slice(at + 1)));
  }
  return registries;
}
