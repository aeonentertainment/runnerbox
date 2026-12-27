import { createHash } from "node:crypto";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerPaths from "../../config/ServerPaths.ts";
import { QueueConfig } from "../../runners/QueueConfig.ts";
import type { Ecosystem } from "./lockedPackage.ts";
import { type Lockfiles, readLockfiles } from "./lockfiles.ts";
import { type PackageAsk, pickPackage } from "./pickPackage.ts";
import { storedCommit, storePackage } from "./packageTree.ts";
import { fetchArchive, PUBLIC_REGISTRIES } from "./registry.ts";
import { unpack } from "./tarball.ts";

export type OpenedPackage = {
  // The store of packages and the commit holding this one's files, read like the pull request's.
  readonly dir: string;
  readonly commit: string;
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly version: string;
  readonly lockfile: string;
  // Files the archive held that were left out: links, or past the size a file may be read at.
  readonly skipped: number;
};

// The source of a package a reviewed commit depends on, at the version its lockfile pins: fetched
// from the public registry, checked against the lockfile's hash, and kept as a commit in a bare
// repository under `.server/review-packages`, so a later review of the same version reads it
// without asking again. Nothing in it is installed or run. A refusal is in words for the reviewer.
export class ReviewPackages extends Context.Service<
  ReviewPackages,
  {
    readonly open: (code: { readonly dir: string; readonly commit: string }, ask: PackageAsk) => Effect.Effect<OpenedPackage, { readonly message: string }>;
  }
>()("runnerbox/server/reviews/ReviewPackages") {}

// How many commits' lockfiles are kept read, for the reviews running now.
const KEPT_LOCKFILES = 20;

const make = Effect.gen(function* () {
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const config = yield* QueueConfig;
  const registries = config.registries ?? PUBLIC_REGISTRIES;
  const store = join(serverDir, "review-packages");
  const lockfiles = new Map<string, Promise<Lockfiles>>();
  // One fetch at a time for each package, so two reviews asking at once share it.
  const opening = new Map<string, Promise<{ readonly commit: string; readonly skipped: number } | { readonly why: string }>>();

  const lockfilesOf = (dir: string, commit: string) => {
    const key = `${dir}\0${commit}`;
    const kept = lockfiles.get(key);
    if (kept !== undefined) return kept;
    const read = readLockfiles(dir, commit);
    lockfiles.set(key, read);
    if (lockfiles.size > KEPT_LOCKFILES) lockfiles.delete(lockfiles.keys().next().value!);
    return read;
  };

  const open = (code: { readonly dir: string; readonly commit: string }, ask: PackageAsk) =>
    Effect.gen(function* () {
      const picked = pickPackage(yield* Effect.promise(() => lockfilesOf(code.dir, code.commit)), ask);
      if (!picked.ok) return yield* Effect.fail({ message: picked.why });
      const { locked } = picked;
      const key = createHash("sha256").update(`${locked.ecosystem}\0${locked.name}\0${locked.version}\0${locked.integrity?.algorithm}\0${locked.integrity?.digest.toString("hex")}`).digest("hex");
      const ref = `refs/packages/${key}`;
      const fetchAndStore = async () => {
        const stored = await storedCommit(store, ref).catch(() => null);
        if (stored !== null) return { commit: stored, skipped: 0 };
        const fetched = await fetchArchive(registries, locked, AbortSignal.timeout(60_000));
        if (!fetched.ok) return { why: fetched.why };
        const unpacked = unpack(fetched.bytes);
        if (!unpacked.ok) return { why: unpacked.why };
        const commit = await storePackage(store, ref, unpacked.files);
        return commit === null ? { why: "it couldn't be stored on the server" } : { commit, skipped: unpacked.skipped };
      };
      const running = opening.get(key) ?? fetchAndStore().finally(() => opening.delete(key));
      opening.set(key, running);
      const result = yield* Effect.promise(() => running);
      if ("why" in result) return yield* Effect.fail({ message: `${locked.name} ${locked.version} can't be read: ${result.why}.` });
      return { dir: store, commit: result.commit, ecosystem: locked.ecosystem, name: locked.name, version: locked.version, lockfile: locked.lockfile, skipped: result.skipped };
    });

  return ReviewPackages.of({ open });
});

export const layer = Layer.effect(ReviewPackages, make);
