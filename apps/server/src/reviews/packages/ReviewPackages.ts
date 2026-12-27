import { createHash } from "node:crypto";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as ServerPaths from "../../config/ServerPaths.ts";
import { QueueConfig } from "../../runners/QueueConfig.ts";
import type { Ecosystem } from "./lockedPackage.ts";
import { type Lockfiles, readLockfiles } from "./lockfiles.ts";
import { type PackageAsk, pickPackage } from "./pickPackage.ts";
import { prepareStore, stillStored, storedPackage, storePackage } from "./packageTree.ts";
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
  // Files the archive held that were left out: past the size a file may be read at, or a path that
  // could point outside the package.
  readonly leftOut: number;
};

type Refused = { readonly message: string };
// The commit a review reads, the repository it's from, and the review's own turn.
type Reviewed = { readonly dir: string; readonly commit: string; readonly repo: string; readonly session: string };

// The source of a package a reviewed commit depends on, at the version its lockfile pins: fetched
// from the public registry, checked against the lockfile's hash, and kept as a commit in a bare
// repository under `.server/review-packages`, so a later review of the same version reads it
// without asking again. Nothing in it is installed or run. A refusal is in words for the reviewer.
export class ReviewPackages extends Context.Service<
  ReviewPackages,
  {
    readonly open: (reviewed: Reviewed, ask: PackageAsk) => Effect.Effect<OpenedPackage, Refused>;
    // What to tell the reviewer when reading a package it opened failed: "try again" when the store
    // was emptied under it, else git's own reason.
    readonly whyUnread: (opened: OpenedPackage, why: string) => Effect.Effect<string>;
  }
>()("runnerbox/server/reviews/ReviewPackages") {}

// How many commits' lockfiles are kept read, for the reviews running now.
const KEPT_LOCKFILES = 20;
// How many packages one review may open, so one review can't fill the server's memory or disk.
export const MAX_PACKAGES_PER_REVIEW = 30;
const KEPT_REVIEWS = 200;
// A package refused for its archive (a hash that doesn't match, an archive that reads two ways) isn't
// fetched again for this long.
const REFUSED_FOR_MS = 60 * 60_000;

const make = Effect.gen(function* () {
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const config = yield* QueueConfig;
  const registries = config.registries ?? PUBLIC_REGISTRIES;
  const store = join(serverDir, "review-packages");
  const ready = yield* Effect.cached(Effect.promise(() => prepareStore(store)));
  // One package fetched, unpacked and stored at a time across the server, so a run of packages that
  // unpack large never holds more than one archive in memory.
  const oneAtATime = yield* Semaphore.make(1);
  const lockfiles = new Map<string, Promise<Lockfiles>>();
  const refused = new Map<string, { readonly why: string; readonly at: number }>();
  const opened = new Map<string, Set<string>>();

  const lockfilesOf = (reviewed: Reviewed) => {
    const key = `${reviewed.dir}\0${reviewed.commit}`;
    const kept = lockfiles.get(key);
    if (kept !== undefined) return kept;
    const read = readLockfiles(reviewed.dir, reviewed.commit, reviewed.repo.split("/")[0] ?? "");
    lockfiles.set(key, read);
    if (lockfiles.size > KEPT_LOCKFILES) lockfiles.delete(lockfiles.keys().next().value!);
    return read;
  };

  // The packages a review has opened, which a fresh one must stay under MAX_PACKAGES_PER_REVIEW of.
  const openedBy = (session: string) => {
    const found = opened.get(session);
    if (found !== undefined) return found;
    const fresh = new Set<string>();
    opened.set(session, fresh);
    if (opened.size > KEPT_REVIEWS) opened.delete(opened.keys().next().value!);
    return fresh;
  };

  const open = (reviewed: Reviewed, ask: PackageAsk) =>
    Effect.gen(function* () {
      const picked = pickPackage(yield* Effect.promise(() => lockfilesOf(reviewed)), ask);
      if (!picked.ok) return yield* Effect.fail({ message: picked.why });
      const { locked } = picked;
      const key = createHash("sha256").update(`${locked.ecosystem}\0${locked.name}\0${locked.version}\0${locked.integrity?.algorithm}\0${locked.integrity?.digest.toString("hex")}`).digest("hex");
      const cantRead = (why: string) => Effect.fail({ message: `${locked.name} ${locked.version} can't be read: ${why}.` });
      // Counted before anything is fetched, whether or not it then opens, so calls made at once, or
      // packages that fail, can't take a review past its cap.
      const mine = openedBy(reviewed.session);
      if (!mine.has(key) && mine.size >= MAX_PACKAGES_PER_REVIEW) return yield* Effect.fail({ message: `This review has already opened ${MAX_PACKAGES_PER_REVIEW} packages, as many as one review may.` });
      mine.add(key);
      const now = yield* Clock.currentTimeMillis;
      const earlier = refused.get(key);
      if (earlier !== undefined && now - earlier.at < REFUSED_FOR_MS) return yield* cantRead(earlier.why);
      if (!(yield* ready)) return yield* cantRead("the server couldn't make a place to keep it");
      const ref = `refs/packages/${key}`;
      // One already stored is read at once, without waiting behind another's fetch.
      const kept = yield* Effect.promise(() => storedPackage(store, ref));
      // The fetch, unpacking and storing hold the server's one place until they've really ended: a
      // call given up aborts its fetch and waits for it to stop before letting the next one in.
      const fetchAndStore = async (signal: AbortSignal) => {
        const again = await storedPackage(store, ref);
        if (again !== null) return again;
        const fetched = await fetchArchive(registries, locked, AbortSignal.any([signal, AbortSignal.timeout(60_000)]));
        if (!fetched.ok) return { why: fetched.why, remember: fetched.lasting };
        const unpacked = unpack(fetched.bytes);
        if (!unpacked.ok) return { why: unpacked.why, remember: true };
        return (await storePackage(store, ref, unpacked.files, unpacked.skipped)) ?? { why: "it couldn't be stored on the server", remember: false };
      };
      const stored =
        kept ??
        (yield* oneAtATime.withPermits(1)(
          Effect.suspend(() => {
            const controller = new AbortController();
            const running = fetchAndStore(controller.signal);
            return Effect.promise(() => running).pipe(Effect.onInterrupt(() => Effect.promise(() => (controller.abort(), running.then(() => undefined, () => undefined)))));
          }),
        ));
      if ("why" in stored) {
        if (stored.remember) refused.set(key, { why: stored.why, at: now });
        if (refused.size > KEPT_REVIEWS * 5) refused.delete(refused.keys().next().value!);
        return yield* cantRead(stored.why);
      }
      return { dir: store, commit: stored.commit, ecosystem: locked.ecosystem, name: locked.name, version: locked.version, lockfile: locked.lockfile, leftOut: stored.skipped };
    });

  const whyUnread = (found: OpenedPackage, why: string) =>
    Effect.promise(() => stillStored(found.dir, found.commit)).pipe(
      Effect.map((still) => (still ? why.replace("in this commit. Use list_files to find it.", "in this package. Use list_package_files to find it.") : "The store of packages was emptied while this was read. Try again.")),
    );

  return ReviewPackages.of({ open, whyUnread });
});

export const layer = Layer.effect(ReviewPackages, make);
