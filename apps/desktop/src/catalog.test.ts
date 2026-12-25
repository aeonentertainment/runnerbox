import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SavedEnvironment } from "@runnerbox/client-runtime";
import { CatalogUnreadable, createCatalog } from "./catalog.ts";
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

test("changes land in the order they were made: a save still writing when a forget comes doesn't bring the entry back, and a failed one doesn't stop the next", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${text}`, decrypt: (text) => text.replace(/^sealed:/, "") });
    const later = { ...environment(null), environmentId: "env-later", routes: [{ kind: "future", via: "example" }], encrypted: false };
    await writeFile(join(directory, "environments.json"), JSON.stringify([later]));
    // Not awaited one by one, as when the app saves an environment and the person forgets it at once.
    for (let round = 0; round < 20; round++) {
      const saving = catalog.save(environment("rbx_secret"));
      const forgetting = catalog.remove("env-paired");
      await Promise.all([saving, forgetting]);
      assert.deepEqual(JSON.parse(await readFile(join(directory, "environments.json"), "utf8")), [later], `round ${round}`);
    }
    // A write that fails, here because a directory sits where the temporary file goes.
    await mkdir(join(directory, "environments.json.tmp"));
    await assert.rejects(catalog.save(environment("rbx_secret")), { code: "EISDIR" });
    await rmdir(join(directory, "environments.json.tmp"));
    await catalog.save(environment(null));
    assert.deepEqual((await catalog.list()).map((saved) => saved.environmentId), ["env-connect"]);
    assert.deepEqual(JSON.parse(await readFile(join(directory, "environments.json"), "utf8"))[0], later, "the later build's entry is still carried through");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a list asked for just after a forget, as by a window reloading, doesn't see the forgotten entry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${text}`, decrypt: (text) => text.replace(/^sealed:/, "") });
    for (let round = 0; round < 20; round++) {
      await catalog.save(environment("rbx_secret"));
      const forgetting = catalog.remove("env-paired");
      assert.deepEqual(await catalog.list(), [], `round ${round}`);
      await forgetting;
    }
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

test("a catalog file that can't be read or parsed is never overwritten: changes are refused and say why", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  const path = join(directory, "environments.json");
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${text}`, decrypt: (text) => text.replace(/^sealed:/, "") });
    for (const text of ['[{"environmentId":"env-paired"', '{"environmentId":"env-paired"}']) {
      await writeFile(path, text);
      assert.deepEqual(await catalog.list(), []);
      await assert.rejects(catalog.save(environment(null)), CatalogUnreadable);
      await assert.rejects(catalog.remove("env-paired"), CatalogUnreadable);
      assert.equal(await readFile(path, "utf8"), text);
    }
    await chmod(path, 0o000);
    await assert.rejects(catalog.save(environment(null)), (error: Error) => error instanceof CatalogUnreadable && error.message.includes(path));
    await chmod(path, 0o600);
    assert.equal(await readFile(path, "utf8"), '{"environmentId":"env-paired"}');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an unreadable catalog says why, and setting it aside keeps the file under a dated name and starts an empty list", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  const path = join(directory, "environments.json");
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => `sealed:${text}`, decrypt: (text) => text.replace(/^sealed:/, "") });
    assert.equal(await catalog.problem(), null, "no file yet is no problem");
    await catalog.save(environment(null));
    assert.equal(await catalog.problem(), null);
    await assert.rejects(catalog.setAside(), /can be read/, "a readable file is never moved");

    await writeFile(path, "[{");
    assert.match((await catalog.problem()) ?? "", /isn't valid JSON/);
    const movedTo = await catalog.setAside();
    assert.match(movedTo, /environments\.unreadable-\d{4}-\d{2}-\d{2}T[\d-]+\.json$/);
    assert.equal(await readFile(movedTo, "utf8"), "[{");
    assert.equal(await catalog.problem(), null);
    await catalog.save(environment(null));
    assert.deepEqual((await catalog.list()).map((saved) => saved.environmentId), ["env-connect"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("setting a file aside never writes over one already at its name", async () => {
  const directory = await mkdtemp(join(tmpdir(), "runnerbox-catalog-"));
  try {
    const catalog = createCatalog(directory, { available: () => true, encrypt: (text) => text, decrypt: (text) => text });
    await writeFile(join(directory, "environments.json"), "[{");
    const movedTo = await catalog.setAside();
    await writeFile(join(directory, "environments.json"), "{");
    // Within the same second the name is taken, so the second file stays where it is.
    const second = await catalog.setAside().then((target) => target, (error: Error) => error.message);
    if (second === movedTo) assert.fail("the first file was written over");
    assert.equal(await readFile(movedTo, "utf8"), "[{");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
