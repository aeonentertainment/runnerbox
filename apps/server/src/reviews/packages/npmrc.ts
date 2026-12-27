import { PUBLIC_NPM } from "./lockedPackage.ts";

// Whether a repository's own .npmrc files leave a package to the public npm registry: neither a
// `registry=` nor its scope's `@scope:registry=` names another. Settings outside the repository,
// in its users' own .npmrc, can't be seen, so a scope set to a private registry only there is
// taken as public (threat model, row on packages a review reads).
export function publicRegistryFor(files: ReadonlyArray<string>) {
  const settings = new Map<string, string>();
  for (const file of files) {
    for (const raw of file.split("\n")) {
      const match = /^\s*(@[^:\s=]+:)?registry\s*=\s*(\S+)\s*$/.exec(raw);
      if (match) settings.set(match[1] ?? "", match[2]!.replace(/\/?$/, "/"));
    }
  }
  const isPublic = (url: string | undefined) => url === undefined || PUBLIC_NPM.includes(url);
  return (name: string) => {
    const scope = name.startsWith("@") ? `${name.slice(0, name.indexOf("/"))}:` : null;
    return scope !== null && settings.has(scope) ? isPublic(settings.get(scope)) : isPublic(settings.get(""));
  };
}
