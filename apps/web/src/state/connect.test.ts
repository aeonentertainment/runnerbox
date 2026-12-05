import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientPlatform, SavedEnvironment } from "@runnerbox/client-runtime";

const relayUrl = "https://relay.example.com";
// Paired by address and also reached through a link the relay no longer lists, so the list takes
// that route out and saves the rest.
const unlisted: SavedEnvironment = { environmentId: "env-1", label: "example", routes: [{ kind: "direct", url: "https://example.com" }, { kind: "connect", relayUrl }], token: null, scopes: ["history:read"], pairedAt: new Date(0).toISOString() };
let forgotten = (_environmentId: string) => {};
const platform: ClientPlatform = {
  // As the hosted catalog does once another tab forgot the pairing: drops it, then refuses the save.
  catalog: {
    list: async () => [unlisted],
    save: async (environment) => {
      forgotten(environment.environmentId);
      throw new Error("Another tab of this app forgot or paired this environment again.");
    },
    remove: async () => {},
    onForgotten: (listener) => void (forgotten = listener),
  },
  connect: {
    followsRelayList: true,
    status: async () => ({ relayUrl, signedIn: true }),
    signOut: async () => {},
    environments: async () => ({ environments: [], organizationsUnavailable: false }),
    owners: async () => ({ userId: "user_example", owners: [] }),
    createProofKey: async () => ({ keyId: "key-1", thumbprint: "thumbprint" }),
    prove: async () => "proof",
    requestCredential: async () => Promise.reject(new Error("relay unreachable")),
  },
};
Object.assign(globalThis, { window: { runnerbox: platform } });
const { runtime } = await import("../runtime.ts");
const { appAtomRegistry } = await import("../rpc/atomRegistry.ts");
const { linkedEnvironmentsAtom } = await import("./connect.ts");

test("a forget that fails while the relay's list is read still gives the list, with the environment off it", async () => {
  await runtime.load();
  const result = await new Promise<{ readonly _tag: string }>((resolve) => {
    const unsubscribe = appAtomRegistry.subscribe(
      linkedEnvironmentsAtom,
      (value) => {
        if (value._tag === "Initial") return;
        queueMicrotask(() => unsubscribe());
        resolve(value);
      },
      { immediate: true },
    );
  });
  assert.deepEqual(result, { ...result, _tag: "Success", value: { environments: [], organizationsUnavailable: false } });
  assert.deepEqual(runtime.store.getState().environments, []);
});
