import { type ClientPlatform, readSavedEnvironment, type SavedEnvironment } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import * as Schema from "effect/Schema";
import { randomId } from "../lib/randomId.ts";

const DATABASE = "runnerbox";
const PAIRINGS = "pairings";

// One environment paired from this page, as kept across loads: its routes other than Connect's,
// its token, and the key the token is bound to. The private half is a non-extractable CryptoKey,
// which IndexedDB keeps as it is: no script can read it out, and the token is useless without it.
// The browser still writes the key into its profile on disk, so a copy of the whole profile may
// carry a working pairing; only the token alone is worth nothing.
type Pairing = { readonly environmentId: string; readonly environment: SavedEnvironment; readonly key: ProofKey };

// A CryptoKey, checked only when a record is read. Every platform imports this module, and a page
// that isn't a secure context, as the desktop app's isn't, has no `CryptoKey` to name at import.
const isCryptoKey = (value: unknown): value is CryptoKey => typeof CryptoKey === "function" && value instanceof CryptoKey;

// What a record must hold to be used. The environment is read on its own, so a record whose key
// is bad still lists its environment, which then says to pair again.
const StoredKey = Schema.Struct({
  privateKey: Schema.declare(isCryptoKey),
  publicJwk: Schema.Struct({ kty: Schema.String, crv: Schema.String, x: Schema.String, y: Schema.String }),
  thumbprint: Schema.String,
});
const StoredPairing = Schema.Struct({ environment: Schema.Unknown, key: Schema.Unknown });
const decodeKey = Schema.decodeUnknownOption(StoredKey);
const decodePairing = Schema.decodeUnknownOption(StoredPairing);
// What a tab says when it forgets a pairing: which one, and the key it was bound to.
const decodeForgotten = Schema.decodeUnknownOption(Schema.Struct({ environmentId: Schema.String, keyId: Schema.String }));

const settled = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const committed = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });

// The hosted app's environments. Ones paired here are kept in IndexedDB with their key; a Connect
// route stays in memory, since each load buys fresh Connect sessions and the relay's list says
// which routes there are. A token is kept only bound to a key this page made. `openTabs` opens a
// channel to this origin's other tabs, on first use, to say which pairings were forgotten here so
// they stop using them at once; a browser that won't open one leaves each tab to find out on load.
export function hostedCatalog(indexedDb: IDBFactory, openTabs?: () => BroadcastChannel): Pick<ClientPlatform, "catalog"> & Required<Pick<ClientPlatform, "pairingKeys">> {
  let channel: BroadcastChannel | undefined;
  let noChannel = openTabs === undefined;
  const tabs = () => {
    if (noChannel || openTabs === undefined) return undefined;
    try {
      return (channel ??= openTabs());
    } catch {
      noChannel = true;
      return undefined;
    }
  };
  const shown = new Map<string, SavedEnvironment>();
  const keys = new Map<string, ProofKey>();
  // Environments this tab has seen in storage, so one forgotten in another tab isn't written back.
  const stored = new Set<string>();
  let persistAsked = false;
  let forgotten = (_environmentId: string) => {};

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
    await committed(transaction);
    return result;
  };

  // Changes the stored pairing only while it's this tab's: bound to `keyId`, or absent where this
  // tab never saw one. Another tab may have forgotten it, or paired it again with another key, since
  // this one read it. Read and change share one transaction, so nothing lands between. Says whether
  // it changed anything.
  const ifOurs = async (environmentId: string, keyId: string, change: (store: IDBObjectStore) => void) => {
    const transaction = (await database()).transaction(PAIRINGS, "readwrite");
    const store = transaction.objectStore(PAIRINGS);
    const read = store.get(environmentId);
    let changed = false;
    read.onsuccess = () => {
      const current = decodePairing(read.result);
      const currentKeyId = current._tag === "Some" ? readSavedEnvironment(current.value.environment)?.proofKeyId : undefined;
      const ours = read.result === undefined ? !stored.has(environmentId) : currentKeyId === keyId;
      if (!ours) return;
      change(store);
      changed = true;
    };
    await committed(transaction);
    return changed;
  };

  // Stops holding a pairing another tab forgot or replaced, and tells the runtime to stop using it.
  const drop = (environmentId: string) => {
    const keyId = shown.get(environmentId)?.proofKeyId;
    shown.delete(environmentId);
    stored.delete(environmentId);
    if (keyId !== undefined) keys.delete(keyId);
    forgotten(environmentId);
  };

  // Asks the browser once to keep this origin's storage under pressure. Best effort: a refusal, or a
  // browser without the API, changes nothing.
  const askToPersist = () => {
    if (persistAsked) return;
    persistAsked = true;
    void globalThis.navigator?.storage?.persist?.().catch(() => false);
  };

  return {
    catalog: {
      async list() {
        // A browser that keeps nothing for this page, such as some private windows, starts empty.
        const kept: ReadonlyArray<unknown> = await run("readonly", (store) => store.getAll()).catch(() => []);
        for (const record of kept) {
          const pairing = decodePairing(record);
          if (pairing._tag === "None") continue;
          const environment = readSavedEnvironment(pairing.value.environment);
          if (environment?.proofKeyId === undefined || shown.has(environment.environmentId)) continue;
          // A key that can't be used isn't registered, so the environment ends as `pairing_lost`.
          const key = decodeKey(pairing.value.key);
          if (key._tag === "Some") keys.set(environment.proofKeyId, key.value);
          stored.add(environment.environmentId);
          shown.set(environment.environmentId, environment);
        }
        return [...shown.values()];
      },
      async save(environment) {
        const { environmentId, proofKeyId } = environment;
        const key = proofKeyId === undefined ? undefined : keys.get(proofKeyId);
        if (environment.token !== null && key === undefined) throw new Error("This page keeps a pairing only bound to a key it made.");
        const routes = environment.routes.filter((route) => route.kind !== "connect");
        if (proofKeyId !== undefined && key !== undefined && routes.length > 0) {
          const pairing: Pairing = { environmentId, environment: { ...environment, routes }, key };
          if (!(await ifOurs(environmentId, proofKeyId, (store) => store.put(pairing)))) {
            drop(environmentId);
            throw new Error("Another tab of this app forgot or paired this environment again. Reload to see it as it is now.");
          }
          stored.add(environmentId);
          askToPersist();
        }
        shown.set(environmentId, environment);
      },
      async remove(environmentId) {
        const keyId = shown.get(environmentId)?.proofKeyId;
        shown.delete(environmentId);
        if (keyId === undefined) return;
        keys.delete(keyId);
        const deleted = await ifOurs(environmentId, keyId, (store) => store.delete(environmentId));
        stored.delete(environmentId);
        if (!deleted) return;
        try {
          tabs()?.postMessage({ environmentId, keyId });
        } catch {
          // The other tabs find out when they next load.
        }
      },
      canSaveTokens: () => database().then(() => true, () => false),
      onForgotten(listener) {
        forgotten = listener;
        const others = tabs();
        if (others === undefined) return;
        others.onmessage = (event: MessageEvent<unknown>) => {
          const message = decodeForgotten(event.data);
          // Only the pairing that was forgotten, not one this tab made again since.
          if (message._tag === "Some" && shown.get(message.value.environmentId)?.proofKeyId === message.value.keyId) drop(message.value.environmentId);
        };
      },
    },
    pairingKeys: {
      async create() {
        const key = await createProofKey();
        const keyId = randomId();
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
