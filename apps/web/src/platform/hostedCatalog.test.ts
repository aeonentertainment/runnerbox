import assert from "node:assert/strict";
import { test } from "node:test";
import type { SavedEnvironment } from "@runnerbox/client-runtime";
import { IDBFactory } from "fake-indexeddb";
import { hostedCatalog } from "./hostedCatalog.ts";

// Two tabs of the hosted app: two catalogs over one origin's IndexedDB, and, when asked for, the
// channel between them.

const twoTabs = (withChannel: boolean) => {
  const storage = new IDBFactory();
  const channels: BroadcastChannel[] = [];
  const open = () => {
    const channel = new BroadcastChannel("runnerbox-pairings-test");
    channels.push(channel);
    return channel;
  };
  const tab = () => hostedCatalog(storage, withChannel ? open : undefined);
  return { a: tab(), b: tab(), storage, close: () => channels.forEach((channel) => channel.close()) };
};

// What a pairing from this tab saves: a token bound to a key the tab made.
const paired = async (tab: ReturnType<typeof hostedCatalog>, token: string): Promise<SavedEnvironment> => {
  const { keyId } = await tab.pairingKeys.create();
  return { environmentId: "env-1", label: "example", routes: [{ kind: "direct", url: "https://env.example.com" }], token, scopes: ["history:read"], pairedAt: new Date(0).toISOString(), proofKeyId: keyId };
};

const stored = async (storage: IDBFactory) => (await hostedCatalog(storage).catalog.list()).map((environment) => environment.token);

test("a pairing one tab forgot isn't written back by another tab's save", async () => {
  const { a, b, storage } = twoTabs(false);
  const environment = await paired(a, "token-a");
  await a.catalog.save(environment);
  await b.catalog.list();
  await a.catalog.remove("env-1");
  // A save B makes from what it still holds, such as pinning a key.
  await b.catalog.save({ ...environment, serverPublicKey: "key" });
  assert.deepEqual(await stored(storage), []);
});

test("a tab's save never replaces a pairing another tab made again with a new key", async () => {
  const { a, b, storage } = twoTabs(false);
  const first = await paired(a, "token-old");
  await a.catalog.save(first);
  await b.catalog.list();
  await b.catalog.remove("env-1");
  await b.catalog.save(await paired(b, "token-new"));

  await a.catalog.save({ ...first, serverPublicKey: "key" });
  assert.deepEqual(await stored(storage), ["token-new"]);
});

test("the other tab hears of a forget at once, and drops the pairing and its key", async () => {
  const { a, b, close } = twoTabs(true);
  try {
    const environment = await paired(a, "token-a");
    await a.catalog.save(environment);
    await b.catalog.list();
    const forgotten = new Promise<string>((resolve) => b.catalog.onForgotten?.(resolve));
    await a.catalog.remove("env-1");
    assert.equal(await forgotten, "env-1");
    assert.deepEqual(await b.catalog.list(), []);
    await assert.rejects(b.pairingKeys.prove(environment.proofKeyId ?? "", { method: "GET", url: "https://env.example.com/" }));
  } finally {
    close();
  }
});
