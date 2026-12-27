import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { integrityOf, packageArchive, tarEntry } from "../../testing/packageArchive.ts";
import { npmEntry } from "./npmEntry.ts";
import { fetchArchive } from "./registry.ts";
import { unpack } from "./tarball.ts";

const archive = packageArchive;
const entry = tarEntry;
const sri = integrityOf;

test("only plain files inside the package are kept: links, paths outside it and devices are dropped", () => {
  const unpacked = unpack(archive(
    entry("package/index.js", "export const a = 1;\n"),
    entry("package/../../etc/passwd", "root"),
    entry("/abs.js", "x"),
    entry("package/link.js", "", "2", "/etc/passwd"),
    entry("package/hard.js", "", "1", "package/index.js"),
    entry("package/dev", "", "3"),
    entry("package/lib/util.js", "export {};\n"),
  ));
  assert.ok(unpacked.ok);
  assert.deepEqual(unpacked.files.map((file) => file.path), ["index.js", "lib/util.js"]);
  assert.equal(unpacked.skipped, 2);
  assert.deepEqual(unpack(Buffer.from("not gzip")), { ok: false, why: "its archive isn't a gzipped tar" });
});

const asked: string[] = [];
const elsewhere: string[] = [];
const good = archive(entry("package/index.js", "export const real = true;\n"));
const registry = createServer((request, response) => {
  asked.push(request.url ?? "");
  if (request.url === "/moved/-/moved-1.0.0.tgz") return void response.writeHead(302, { location: "http://127.0.0.1:1/x.tgz" }).end();
  if (request.url?.endsWith(".tgz")) return void response.writeHead(200).end(good);
  response.writeHead(404).end();
});
const lockfileAddress = createServer((request, response) => {
  elsewhere.push(request.url ?? "");
  response.writeHead(200).end(good);
});
await Promise.all([registry, lockfileAddress].map((server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))));
after(() => Promise.all([registry, lockfileAddress].map((server) => new Promise((resolve) => server.close(resolve)))));
const port = (server: typeof registry) => {
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};
const registries = { npm: `http://127.0.0.1:${port(registry)}`, crates: `http://127.0.0.1:${port(registry)}` };
const signal = AbortSignal.timeout(10_000);

test("the archive is asked for at the registry's fixed address only, and kept only if it matches the lockfile's hash", async () => {
  // A lockfile's address is the pull request author's to write; it decides only whether to ask.
  const locked = npmEntry("package-lock.json", "expo-router", "58.1.1", { resolved: `https://registry.npmjs.org/expo-router/-/expo-router-58.1.1.tgz`, publicRegistry: false }, sri(good));
  const fetched = await fetchArchive(registries, locked, signal);
  assert.ok(fetched.ok);
  assert.deepEqual(asked, ["/expo-router/-/expo-router-58.1.1.tgz"]);
  const scoped = npmEntry("package-lock.json", "@scope/name", "1.0.0", { resolved: "https://registry.npmjs.org/@scope/name/-/name-1.0.0.tgz", publicRegistry: false }, sri(good));
  assert.ok((await fetchArchive(registries, scoped, signal)).ok);
  assert.equal(asked.at(-1), "/@scope/name/-/name-1.0.0.tgz");
  const tampered = npmEntry("package-lock.json", "expo-router", "58.1.1", { resolved: null, publicRegistry: true }, sri(Buffer.from("something else")));
  assert.deepEqual(await fetchArchive(registries, tampered, signal), { ok: false, why: "what the registry sent doesn't match the lockfile's hash" });
});

test("a refused package asks nothing, and a redirect isn't followed", async () => {
  const before = asked.length;
  const privateOne = npmEntry("package-lock.json", "@corp/secret", "1.0.0", { resolved: `http://127.0.0.1:${port(lockfileAddress)}/@corp/secret.tgz`, publicRegistry: false }, sri(good));
  assert.deepEqual(await fetchArchive(registries, privateOne, signal), { ok: false, why: "the lockfile says it doesn't come from the public npm registry" });
  assert.equal(asked.length, before);
  assert.deepEqual(elsewhere, []);
  const moved = npmEntry("package-lock.json", "moved", "1.0.0", { resolved: null, publicRegistry: true }, sri(good));
  assert.deepEqual(await fetchArchive(registries, moved, signal), { ok: false, why: "the registry answered 302" });
});
