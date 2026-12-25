import { access, constants, link, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSavedEnvironment, type SavedEnvironment, storedExcept } from "@runnerbox/client-runtime";
import { sealSecret } from "./sealSecret.ts";

// Saved environments on disk, in the app's own data directory. Tokens are encrypted with the OS
// keychain, and an environment with a token isn't saved without one, so the file alone doesn't let
// anyone reach a server. Entries this build can't read, written by a later one, are kept as stored.

export class CatalogUnreadable extends Error {
  constructor(path: string, reason: string) {
    super(`Runnerbox can't read its saved machines in ${path} (${reason}), so it changed nothing rather than overwrite them. Fix or move that file, then try again.`);
  }
}

export type TokenCipher = {
  readonly available: () => boolean;
  readonly encrypt: (text: string) => string;
  readonly decrypt: (text: string) => string;
};

export function createCatalog(directory: string, cipher: TokenCipher) {
  const path = join(directory, "environments.json");

  // The stored entries, or none before the first save. A file that's there but can't be read as a
  // list throws, so a change never writes over environments it couldn't see.
  const readStored = async (): Promise<unknown[]> => {
    const text = await readFile(path, "utf8").catch((error: unknown) => {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT") return "[]";
      throw new CatalogUnreadable(path, code === "EACCES" || code === "EPERM" ? "it isn't allowed to read it" : `it can't be read: ${String(code ?? error)}`);
    });
    const stored: unknown = (() => {
      try {
        return JSON.parse(text);
      } catch {
        throw new CatalogUnreadable(path, "it isn't valid JSON");
      }
    })();
    if (!Array.isArray(stored)) throw new CatalogUnreadable(path, "it isn't a list");
    return stored;
  };

  // A token that won't decrypt, after the keychain was reset say, lists as none, which the runtime
  // reports as a pairing to redo, rather than failing the whole list.
  const opened = (sealed: string) => {
    try {
      return cipher.decrypt(sealed);
    } catch {
      return null;
    }
  };

  const writeStored = async (stored: ReadonlyArray<unknown>) => {
    const temporary = `${path}.tmp`;
    await writeFile(temporary, JSON.stringify(stored, null, 2), { mode: 0o600 });
    await rename(temporary, path);
  };

  // Each read and change of the file takes its turn, in the order it was asked for, so a save still
  // writing when a forget comes can't put the entry back after it, and a list asked for after a
  // forget, as by a window reloading, doesn't see the entry. One that fails doesn't hold up the next.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <A>(work: () => Promise<A>) => {
    const turn = last.then(work);
    last = turn.catch(() => undefined);
    return turn;
  };
  const change = (next: (stored: unknown[]) => ReadonlyArray<unknown>) => inTurn(async () => writeStored(next(await readStored())));

  return {
    async list(): Promise<SavedEnvironment[]> {
      // An unreadable file lists nothing, so the app still opens; the first change says why.
      const stored = await inTurn(readStored).catch((error: unknown) => {
        if (error instanceof CatalogUnreadable) return [];
        throw error;
      });
      // Each entry's `encrypted` flag says how its token was written, read with that entry so one
      // this build can't read takes its flag with it.
      return stored.flatMap((entry) => {
        const environment = readSavedEnvironment(entry);
        if (environment === undefined) return [];
        const encrypted = typeof entry === "object" && entry !== null && "encrypted" in entry && entry.encrypted === true;
        return [{ ...environment, token: environment.token !== null && encrypted ? opened(environment.token) : environment.token }];
      });
    },
    async save(environment: SavedEnvironment) {
      // A Connect-only environment has no token, so there's nothing to encrypt.
      const entry = environment.token === null ? { ...environment, encrypted: false } : { ...environment, token: sealSecret(cipher, environment.token), encrypted: true };
      await change((stored) => [...storedExcept(stored, environment.environmentId), entry]);
    },
    async remove(environmentId: string) {
      await change((stored) => storedExcept(stored, environmentId));
    },
    // Why the file can't be read and written, or null when it can, which pairing asks before it
    // spends a code.
    problem: () =>
      inTurn(async (): Promise<string | null> => {
        try {
          await readStored();
        } catch (error) {
          if (error instanceof CatalogUnreadable) return error.message;
          throw error;
        }
        return access(directory, constants.W_OK).then(
          () => null,
          () => `Runnerbox can't write its saved machines in ${directory}, so it won't save a change there. Let your account write to that folder, then try again.`,
        );
      }),
    // Moves an unreadable file aside with the time in its name, never over another file, so the
    // list starts empty and the old one can still be looked at. Gives where it went.
    setAside: () =>
      inTurn(async () => {
        const unreadable = await readStored().then(
          () => false,
          (error: unknown) => error instanceof CatalogUnreadable,
        );
        if (!unreadable) throw new Error("The saved machines file can be read, so it stays where it is.");
        const target = join(directory, `environments.unreadable-${new Date().toISOString().replace(/:/g, "-").replace(/\.\d+Z$/, "")}.json`);
        // A hard link can't replace a file already at the target, so nothing is ever written over.
        await link(path, target).catch((error: unknown) => {
          const exists = error instanceof Error && "code" in error && error.code === "EEXIST";
          throw new Error(exists ? `${target} already exists, so the file stays where it is. Try again in a second.` : `The file couldn't be set aside: ${error instanceof Error ? error.message : String(error)}`);
        });
        await unlink(path);
        return target;
      }),
  };
}
