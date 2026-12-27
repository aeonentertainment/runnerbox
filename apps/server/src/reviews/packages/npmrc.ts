// A scope ("" for the default) and the registry address a settings file gives it.
export type RegistrySetting = readonly [scope: string, address: string];

const REGISTRY_KEY = /^(@[a-z0-9][a-z0-9._~-]*:)?registry$/;

// The registry settings in one .npmrc, or null unless every line is one runnerbox understands
// completely, so anything else falls through to private. Read the way npm reads it (its `ini`
// format): lines split on any line ending, `;` and `#` starting a comment at a line's start or after
// a space, either side of `=` quoted or not. A section, a line that isn't `key=value`, or a key that
// mentions a registry but isn't exactly `registry` or `@scope:registry` (such as `@${ORG}:registry`)
// makes the whole file not understood. Keys starting with `//` are a host's login, and say nothing.
export function npmrcRegistries(body: string): ReadonlyArray<RegistrySetting> | null {
  const settings: RegistrySetting[] = [];
  const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  for (const raw of body.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/(^|\s)[;#].*$/, "").trim();
    if (line === "") continue;
    const at = line.indexOf("=");
    if (at <= 0) return null;
    const key = unquote(line.slice(0, at));
    // A key starting with `//` holds only a login or connection detail for one host, such as
    // `//registry.npmjs.org/:_authToken=${NPM_TOKEN}`, never where packages come from.
    if (key.startsWith("//") || !/registry/i.test(key)) continue;
    const match = REGISTRY_KEY.exec(key);
    if (match === null) return null;
    settings.push([match[1]?.slice(0, -1) ?? "", unquote(line.slice(at + 1))]);
  }
  return settings;
}
