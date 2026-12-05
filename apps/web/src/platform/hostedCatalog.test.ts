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
  const tab = () => {
    const catalog = hostedCatalog(storage, withChannel ? open : undefined);
    // Each tab's runtime listens for what to stop using; here, a record of it.
    const dropped: string[] = [];
    catalog.catalog.onForgotten?.((environmentId) => dropped.push(environmentId));
    return { ...catalog, dropped };
  };
  return { a: tab(), b: tab(), storage, close: () => channels.forEach((channel) => channel.close()) };
};

// What a pairing from this tab saves: a token bound to a key the tab made.
const paired = async (tab: ReturnType<typeof hostedCatalog>, token: string): Promise<SavedEnvironment> => {
  const { keyId } = await tab.pairingKeys.create();
  return { environmentId: "env-1", label: "example", routes: [{ kind: "direct", url: "https://env.example.com" }], token, scopes: ["history:read"], pairedAt: new Date(0).toISOString(), proofKeyId: keyId };
};

const stored = async (storage: IDBFactory) => (await hostedCatalog(storage).catalog.list()).map((environment) => environment.token);
// Lets a message on the channel arrive.
const delivered = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a save from what a tab still holds is refused once another tab forgot the pairing, and the tab drops it", async () => {
  const { a, b, storage } = twoTabs(false);
  const environment = await paired(a, "token-a");
  await a.catalog.save(environment);
  await b.catalog.list();
  await a.catalog.remove("env-1");
  // Such as pinning a key.
  await assert.rejects(b.catalog.save({ ...environment, serverPublicKey: "key" }), /Another tab/);
  assert.deepEqual(b.dropped, ["env-1"]);
  assert.deepEqual(await stored(storage), []);
});

test("a stale save never replaces a pairing another tab made again with a new key", async () => {
  const { a, b, storage } = twoTabs(false);
  const first = await paired(a, "token-old");
  await a.catalog.save(first);
  await b.catalog.list();
  await b.catalog.remove("env-1");
  await b.catalog.save(await paired(b, "token-new"));

  await assert.rejects(a.catalog.save({ ...first, serverPublicKey: "key" }), /Another tab/);
  assert.deepEqual(await stored(storage), ["token-new"]);
});

test("a stale forget leaves a pairing another tab made again", async () => {
  const { a, b, storage } = twoTabs(false);
  await a.catalog.save(await paired(a, "token-old"));
  await b.catalog.list();
  await a.catalog.remove("env-1");
  await a.catalog.save(await paired(a, "token-new"));

  await b.catalog.remove("env-1");
  assert.deepEqual(await stored(storage), ["token-new"]);
});

test("a tab that heard of a forget drops the pairing and its key, and can pair it again", async () => {
  const { a, b, storage, close } = twoTabs(true);
  try {
    const environment = await paired(a, "token-a");
    await a.catalog.save(environment);
    await b.catalog.list();
    await a.catalog.remove("env-1");
    await delivered();
    assert.deepEqual(b.dropped, ["env-1"]);
    assert.deepEqual(await b.catalog.list(), []);
    await assert.rejects(b.pairingKeys.prove(environment.proofKeyId ?? "", { method: "GET", url: "https://env.example.com/" }));

    await b.catalog.save(await paired(b, "token-b"));
    assert.deepEqual(await stored(storage), ["token-b"]);
  } finally {
    close();
  }
});

test("the tab that forgot a pairing can pair it again, and the other tab keeps nothing of the old one", async () => {
  const { a, b, storage, close } = twoTabs(true);
  try {
    await a.catalog.save(await paired(a, "token-old"));
    await b.catalog.list();
    await a.catalog.remove("env-1");
    await a.catalog.save(await paired(a, "token-new"));
    await delivered();
    assert.deepEqual(b.dropped, ["env-1"]);
    assert.deepEqual(await stored(storage), ["token-new"]);
  } finally {
    close();
  }
});

test("a channel that can't be opened leaves the tab working on its own", async () => {
  const tab = hostedCatalog(new IDBFactory(), () => {
    throw new Error("no channel");
  });
  tab.catalog.onForgotten?.(() => {});
  await tab.catalog.save(await paired(tab, "token"));
  await tab.catalog.remove("env-1");
  assert.deepEqual(await tab.catalog.list(), []);
});
