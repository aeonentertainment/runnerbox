import { createPublicKey, verify } from "node:crypto";

// A key releases are signed with: its Ed25519 public key as SPKI PEM, and a name to tell keys
// apart in release-keys.json while one replaces another.
export type ReleaseKey = { readonly id: string; readonly publicKey: string };

// The release files that are signed. runnerbox.js is the one a server installs; the web archive
// is what an operator hosts (docs/web-setup.md).
export type SignedFile = "runnerbox.js" | "runnerbox-web.tar.gz";

// What a release's signature covers: its version as well as its file, so a signed old release
// can't be served under a newer tag. The prefix keeps it from being taken for anything else the
// key could sign. runnerbox.js's message names no file, as it always has; any other file's names
// it, so a signature for one file never passes for another.
export const releaseMessage = (version: string, sha256: string, file: SignedFile = "runnerbox.js") =>
  `runnerbox-release:v1\n${version}\n${sha256}${file === "runnerbox.js" ? "" : `\n${file}`}`;

// Whether `signature`, the base64 text of a `.sig` file, is one of `keys` signing this file,
// version and checksum. A key that doesn't parse matches nothing.
export function verifyRelease(keys: ReadonlyArray<ReleaseKey>, version: string, sha256: string, signature: string, file: SignedFile = "runnerbox.js") {
  const bytes = Buffer.from(signature.trim(), "base64");
  if (bytes.length !== 64) return false;
  const message = Buffer.from(releaseMessage(version, sha256, file));
  return keys.some((key) => {
    try {
      return verify(null, message, createPublicKey(key.publicKey), bytes);
    } catch {
      return false;
    }
  });
}
