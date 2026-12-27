import { createHash } from "node:crypto";
import type { Integrity } from "./lockedPackage.ts";

const STRENGTH = { sha512: 3, sha384: 2, sha256: 1 } as const;
const isAlgorithm = (name: string): name is keyof typeof STRENGTH => name in STRENGTH;

// The strongest hash in a Subresource Integrity string, as npm, pnpm, yarn and bun lockfiles write
// it ("sha512-<base64>", maybe several). SHA-1 alone is too weak to check by, so it reads as none.
export function integrityOf(sri: string | undefined | null): Integrity | null {
  const found = (sri ?? "").trim().split(/\s+/).flatMap((part) => {
    const match = /^(sha\d+)-([A-Za-z0-9+/]+={0,2})$/.exec(part);
    return match && isAlgorithm(match[1]!) ? [{ algorithm: match[1], digest: Buffer.from(match[2]!, "base64") }] : [];
  });
  return found.toSorted((a, b) => STRENGTH[b.algorithm] - STRENGTH[a.algorithm])[0] ?? null;
}

// A crate's checksum in Cargo.lock: SHA-256 of its archive, in hex.
export const sha256Hex = (hex: string | undefined): Integrity | null => (hex !== undefined && /^[0-9a-f]{64}$/.test(hex) ? { algorithm: "sha256", digest: Buffer.from(hex, "hex") } : null);

// Whether `bytes` are the archive the lockfile pinned.
export const matches = (bytes: Uint8Array, integrity: Integrity) => createHash(integrity.algorithm).update(bytes).digest().equals(integrity.digest);
