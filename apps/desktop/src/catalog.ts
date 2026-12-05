import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSavedEnvironment, type SavedEnvironment, storedExcept } from "@runnerbox/client-runtime";
import { sealSecret } from "./sealSecret.ts";

// Saved environments on disk, in the app's own data directory. Tokens are encrypted with the OS
// keychain, and an environment with a token isn't saved without one, so the file alone doesn't let
// anyone reach a server. Entries this build can't read, written by a later one, are kept as stored.

export type TokenCipher = {
  readonly available: () => boolean;
  readonly encrypt: (text: string) => string;
  readonly decrypt: (text: string) => string;
};

export function createCatalog(directory: string, cipher: TokenCipher) {
  const path = join(directory, "environments.json");

  const readStored = async (): Promise<unknown> => {
    const text = await readFile(path, "utf8").catch(() => "[]");
    try {
      return JSON.parse(text);
    } catch {
      return [];
    }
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
  const change = (next: (stored: unknown) => ReadonlyArray<unknown>) => inTurn(async () => writeStored(next(await readStored())));

  return {
    async list(): Promise<SavedEnvironment[]> {
      const stored = await inTurn(readStored);
      if (!Array.isArray(stored)) return [];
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
  };
}
