import { matches } from "./integrity.ts";
import type { LockedPackage } from "./lockedPackage.ts";

export const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

// Where each ecosystem's archives are asked for: fixed, never an address from a lockfile. Tests
// point them at a stand-in.
export type Registries = { readonly npm: string; readonly crates: string };
export const PUBLIC_REGISTRIES: Registries = { npm: "https://registry.npmjs.org", crates: "https://static.crates.io/crates" };

// A package's archive at its registry's fixed address, built from a name and version the lockfile
// readers already checked hold nothing that could leave the path.
export const archiveUrl = (registries: Registries, locked: Pick<LockedPackage, "ecosystem" | "name" | "version">) =>
  locked.ecosystem === "npm"
    ? `${registries.npm}/${locked.name}/-/${locked.name.slice(locked.name.lastIndexOf("/") + 1)}-${locked.version}.tgz`
    : `${registries.crates}/${locked.name}/${locked.name}-${locked.version}.crate`;

// `lasting` is a refusal asking again won't change: the registry has no such version, or what it
// sent is too large or isn't what the lockfile pinned.
export type Fetched = { readonly ok: true; readonly bytes: Buffer } | { readonly ok: false; readonly why: string; readonly lasting: boolean };

// The archive of one locked package, and only if it hashes to what the lockfile holds. What's sent
// out is its name and version, to the public registry. No redirect is followed, it's cut off past
// MAX_ARCHIVE_BYTES, and it gives up after 30 seconds.
export async function fetchArchive(registries: Registries, locked: LockedPackage, signal: AbortSignal): Promise<Fetched> {
  if (signal.aborted) return { ok: false, why: "the review stopped asking for it", lasting: false };
  if (locked.refused !== null || locked.integrity === null) return { ok: false, why: locked.refused ?? "the lockfile has no hash to check it by", lasting: true };
  const response = await fetch(archiveUrl(registries, locked), { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]), headers: { "user-agent": "runnerbox" } }).catch(() => null);
  if (response === null) return { ok: false, why: "the registry couldn't be reached", lasting: false };
  if (response.status === 404) return { ok: false, why: "the registry has no such version", lasting: true };
  if (response.status !== 200 || response.body === null) return { ok: false, why: `the registry answered ${response.status}`, lasting: false };
  if (Number(response.headers.get("content-length") ?? 0) > MAX_ARCHIVE_BYTES) return { ok: false, why: "its archive is larger than 32 MB", lasting: true };
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_ARCHIVE_BYTES) {
        await reader.cancel();
        return { ok: false, why: "its archive is larger than 32 MB", lasting: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, why: "the registry stopped sending it", lasting: false };
  }
  const bytes = Buffer.concat(chunks);
  return matches(bytes, locked.integrity) ? { ok: true, bytes } : { ok: false, why: "what the registry sent doesn't match the lockfile's hash", lasting: true };
}
