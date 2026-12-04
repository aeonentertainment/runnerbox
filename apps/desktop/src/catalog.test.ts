import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SavedEnvironment } from "@runnerbox/client-runtime";
import { createCatalog } from "./catalog.ts";
import { KeychainUnavailable } from "./sealSecret.ts";

const environment = (token: string | null): SavedEnvironment => ({
  environmentId: token ? "env-paired" : "env-connect",
  label: "example",
  routes: token ? [{ kind: "direct", url: "http://127.0.0.1:4517" }] : [{ kind: "connect", relayUrl: "https://relay.example.com" }],
  token,
  scopes: ["history:read"],
  pairedAt: new Date(0).toISOString(),
});

test("an environment a later build saved is kept as it was, and its neighbours keep their own tokens", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${text}`, decrypt: (text) => text.replace(/^sealed:/, "") });
    const later = { ...environment(null), environmentId: "env-later", routes: [{ kind: "future", via: "example" }], encrypted: false };
    const paired = { ...environment("sealed:rbx_secret"), encrypted: true };
    await writeFile(join(directory, "environments.json"), JSON.stringify([later, paired]));

    assert.deepEqual((await catalog.list()).map((saved) => [saved.environmentId, saved.token]), [["env-paired", "rbx_secret"]]);
    await catalog.save(environment(null));
    await catalog.remove("env-connect");
    assert.deepEqual(JSON.parse(await readFile(join(directory, "environments.json"), "utf8")), [later, paired]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a token that won't decrypt lists its environment with no token, and the others as they are", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const catalog = createCatalog(directory, {
      available: () => true,
      encrypt: (text) => `sealed:${text}`,
      decrypt: (text) => {
        if (!text.startsWith("sealed:")) throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
        return text.slice(7);
      },
    });
    const reset = { ...environment("from-an-old-keychain"), environmentId: "env-reset", encrypted: true };
    await writeFile(join(directory, "environments.json"), JSON.stringify([reset, { ...environment("sealed:rbx_secret"), encrypted: true }]));
    assert.deepEqual((await catalog.list()).map((saved) => [saved.environmentId, saved.token]), [["env-reset", null], ["env-paired", "rbx_secret"]]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a save replaces an unreadable entry with its ID, and entries that aren't objects are kept but never listed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${text}`, decrypt: (text) => text.replace(/^sealed:/, "") });
    const twin = { ...environment("sealed:old"), routes: [{ kind: "future" }], encrypted: true };
    const notObjects = [null, "example", 3, [twin]];
    await writeFile(join(directory, "environments.json"), JSON.stringify([...notObjects, twin]));
    assert.deepEqual(await catalog.list(), []);

    await catalog.save(environment("rbx_secret"));
    assert.deepEqual(JSON.parse(await readFile(join(directory, "environments.json"), "utf8")), [...notObjects, { ...environment("sealed:rbx_secret"), encrypted: true }]);
    assert.deepEqual((await catalog.list()).map((saved) => saved.token), ["rbx_secret"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a token is never written in the clear: without a keychain it isn't saved at all", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const noKeychain = createCatalog(directory, { available: () => false, encrypt: (text) => text, decrypt: (text) => text });
    await assert.rejects(noKeychain.save(environment("rbx_secret")), KeychainUnavailable);
    assert.equal(await readFile(join(directory, "environments.json"), "utf8").catch(() => "missing"), "missing");
    // A Connect-only environment has no token, so it can still be saved.
    await noKeychain.save(environment(null));

    const keychain = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${Buffer.from(text).toString("base64")}`, decrypt: (text) => Buffer.from(text.slice(7), "base64").toString() });
    await keychain.save(environment("rbx_secret"));
    const onDisk = await readFile(join(directory, "environments.json"), "utf8");
    assert.ok(!onDisk.includes("rbx_secret"));
    assert.deepEqual((await keychain.list()).map((saved) => saved.token), [null, "rbx_secret"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
