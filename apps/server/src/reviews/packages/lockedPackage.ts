// One package a lockfile pins, as the reviewer may read it: its ecosystem, name and version, the hash
// the lockfile holds for its archive, and whether the entry points at the public registry. `refused`
// says why it can't be read, in words for the reviewer: a private or unknown registry, no hash, a
// workspace or git package. Everything here comes from a lockfile at the pull request's head.
export type Ecosystem = "npm" | "crates";
export type Integrity = { readonly algorithm: "sha512" | "sha384" | "sha256"; readonly digest: Buffer };
export type LockedPackage = {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly version: string;
  readonly lockfile: string;
  readonly integrity: Integrity | null;
  readonly refused: string | null;
};

// The public registries a lockfile may point at, by the start of a `resolved` URL. registry.yarnpkg.com
// serves the same packages as registry.npmjs.org.
export const PUBLIC_NPM = ["https://registry.npmjs.org/", "https://registry.yarnpkg.com/"];
export const PUBLIC_CRATES = ["registry+https://github.com/rust-lang/crates.io-index", "sparse+https://index.crates.io/"];

// npm's rule for a package name, scoped or not, and a version with nothing in it that could reach a
// URL's path, so either is safe in the registry's fixed URL.
export const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
export const CRATE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,99}$/;
