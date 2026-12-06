import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientPlatform } from "@runnerbox/client-runtime";

// The desktop app's runnerbox:// page isn't a secure context, so it has no WebCrypto globals. Every
// platform module loads there, the hosted one's included, so none may name them at import.
test("a page with no WebCrypto still loads the platform code and gets the desktop bridge", async () => {
  Reflect.deleteProperty(globalThis, "CryptoKey");
  const { choosePlatform } = await import("./choosePlatform.ts");
  const bridge: ClientPlatform = { catalog: { list: async () => [], save: async () => {}, remove: async () => {} } };
  const choice = await choosePlatform(bridge, () => assert.fail("config.json was fetched"), false);
  assert.equal(choice.kind, "desktop");
});
