import type { ArchiveEntry } from "./readArchive.ts";

// What the web bundle may hold, as paths relative to the site's root. `config.json`, anything
// Cloudflare reads as configuration (`_headers`, `_redirects`, `_worker.js`, `_routes.json`,
// `.assetsignore`), another page, or a service worker would change what the origin does, so the
// bundle can't carry one; the deploy writes the configuration itself.
const SERVICE_WORKER = /(^|\/)(sw|service-?worker)([.-][^/]*)?\.m?js$/i;

export function siteEntries(entries: ReadonlyArray<ArchiveEntry>): ReadonlyArray<ArchiveEntry> {
  const seen = new Set<string>();
  const kept: ArchiveEntry[] = [];
  for (const entry of entries) {
    const name = entry.name.replace(/^(\.\/)+/, "").replace(/\/$/, "");
    if (name === "" || name === ".") continue;
    const segments = name.split("/");
    if (name.startsWith("/") || segments.some((segment) => segment === "" || segment === "." || segment === "..") || /[\\\0-\x1f]/.test(name)) {
      throw new Error(`The archive holds "${entry.name}", a path outside the bundle.`);
    }
    if (/^[._]/.test(segments[0] ?? "") || name === "config.json") throw new Error(`The archive holds "${name}", which only the deploy writes.`);
    if (SERVICE_WORKER.test(name)) throw new Error(`The archive holds "${name}", which looks like a service worker.`);
    if (/\.html?$/i.test(name) && name !== "index.html") throw new Error(`The archive holds "${name}"; the only page is index.html.`);
    if (seen.has(name)) throw new Error(`The archive holds "${name}" twice.`);
    seen.add(name);
    kept.push({ ...entry, name });
  }
  if (!kept.some((entry) => entry.name === "index.html" && entry.kind === "file")) throw new Error("The archive holds no index.html, so it isn't the web bundle.");
  return kept;
}
