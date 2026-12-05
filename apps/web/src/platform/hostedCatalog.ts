import { type ClientPlatform, readSavedEnvironment, type SavedEnvironment } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";

const DATABASE = "runnerbox";
const PAIRINGS = "pairings";

// One environment paired from this page, as kept across loads: its routes other than Connect's,
// its token, and the key the token is bound to. The private half is a non-extractable CryptoKey,
// which IndexedDB keeps as it is: no script can read it out, and the token is useless without it.
// The browser still writes the key into its profile on disk, so a copy of the whole profile may
// carry a working pairing; only the token alone is worth nothing.
type Pairing = { readonly environmentId: string; readonly environment: SavedEnvironment; readonly key: ProofKey };

const settled = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

// The hosted app's environments. Ones paired here are kept in IndexedDB with their key; a Connect
// route stays in memory, since each load buys fresh Connect sessions and the relay's list says
// which routes there are. A token is kept only bound to a key this page made.
export function hostedCatalog(indexedDb: IDBFactory): Pick<ClientPlatform, "catalog"> & Required<Pick<ClientPlatform, "pairingKeys">> {
  const shown = new Map<string, SavedEnvironment>();
  const keys = new Map<string, ProofKey>();

  let opened: Promise<IDBDatabase> | undefined;
  const database = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDb.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(PAIRINGS, { keyPath: "environmentId" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      opened = undefined;
      throw error;
    }));

  // Runs one request and waits for its transaction to commit, so a save is on disk when it returns.
  const run = async <A>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<A>) => {
    const transaction = (await database()).transaction(PAIRINGS, mode);
    const result = settled(use(transaction.objectStore(PAIRINGS)));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
    return result;
  };

  return {
    catalog: {
      async list() {
        // A browser that keeps nothing for this page, such as some private windows, starts empty.
        const kept = await run("readonly", (store) => store.getAll() as IDBRequest<Pairing[]>).catch(() => []);
        for (const pairing of kept) {
          const environment = readSavedEnvironment(pairing.environment);
          if (environment?.proofKeyId === undefined || shown.has(environment.environmentId)) continue;
          keys.set(environment.proofKeyId, pairing.key);
          shown.set(environment.environmentId, environment);
        }
        return [...shown.values()];
      },
      async save(environment) {
        const key = environment.proofKeyId === undefined ? undefined : keys.get(environment.proofKeyId);
        if (environment.token !== null && key === undefined) throw new Error("This page keeps a pairing only bound to a key it made.");
        const routes = environment.routes.filter((route) => route.kind !== "connect");
        if (key !== undefined && routes.length > 0) {
          const pairing: Pairing = { environmentId: environment.environmentId, environment: { ...environment, routes }, key };
          await run("readwrite", (store) => store.put(pairing));
        }
        shown.set(environment.environmentId, environment);
      },
      async remove(environmentId) {
        const keyId = shown.get(environmentId)?.proofKeyId;
        shown.delete(environmentId);
        if (keyId === undefined) return;
        keys.delete(keyId);
        await run("readwrite", (store) => store.delete(environmentId));
      },
      canSaveTokens: () => database().then(() => true, () => false),
    },
    pairingKeys: {
      async create() {
        const key = await createProofKey();
        const keyId = crypto.randomUUID();
        keys.set(keyId, key);
        return { keyId, thumbprint: key.thumbprint };
      },
      async prove(keyId, request) {
        const key = keys.get(keyId);
        if (key === undefined) throw new Error("This pairing's key is gone. Pair again.");
        return createProof(key, request);
      },
    },
  };
}
