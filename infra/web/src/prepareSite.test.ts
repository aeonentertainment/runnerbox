import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { releaseMessage } from "../../../apps/server/src/update/supervisor/signature.ts";
import { readHostInputs } from "./hostInputs.ts";
import { prepareSite } from "./prepareSite.ts";
import { readArchive } from "./readArchive.ts";
import { contentSecurityPolicy, headersFile } from "./securityHeaders.ts";
import { siteEntries } from "./siteEntries.ts";
import { type TestEntry, ustar } from "./testing/ustar.ts";

const work = mkdtempSync(join(tmpdir(), "runnerbox-web-"));
after(() => rmSync(work, { recursive: true, force: true }));
const inputs = readHostInputs({ relayUrl: "https://relay.example.com" });
const VERSION = "0.3.2-nightly.20261115.1";
const throwawayKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKey };
};
const key = throwawayKey();
const keys = [{ id: "test", publicKey: key.publicKey }];
const signed = { version: VERSION, keys };
let made = 0;

// An archive as a release ships it: its sha256 beside it, and signed by `key` unless told otherwise.
function release(entries: ReadonlyArray<TestEntry>, signWith = key.privateKey, message = (sha256: string) => releaseMessage(VERSION, sha256, "runnerbox-web.tar.gz")) {
  const dir = join(work, `release-${++made}`);
  mkdirSync(dir);
  const artifact = join(dir, "runnerbox-web.tar.gz");
  writeFileSync(artifact, ustar(entries));
  const sha256 = createHash("sha256").update(readFileSync(artifact)).digest("hex");
  writeFileSync(`${artifact}.sha256`, `${sha256}  runnerbox-web.tar.gz\n`);
  writeFileSync(`${artifact}.sig`, `${sign(null, Buffer.from(message(sha256)), signWith).toString("base64")}\n`);
  return artifact;
}
// The app's own page, with the desktop app's policy in its meta tag.
const PAGE = readFileSync(new URL("../../../apps/web/index.html", import.meta.url), "utf8");
const metaPolicy = (html: string) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1];
const bundle: ReadonlyArray<TestEntry> = [
  { name: "./", type: "5" },
  { name: "./index.html", data: PAGE },
  { name: "./assets/", type: "5" },
  { name: "./assets/index-abc.js", data: "console.log(1)" },
];
// Where a refused preparation would have written: under a parent it also had to make.
const fresh = () => join(work, `out-${++made}`, "site");

test("a signed release becomes a directory with the bundle as built, the relay's config.json and the headers", () => {
  const out = join(work, "site");
  prepareSite({ artifact: release(bundle), out, inputs, provenance: signed });
  assert.deepEqual(readdirSync(out, { recursive: true }).sort(), ["_headers", "assets", "assets/index-abc.js", "config.json", "index.html"]);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "config.json"), "utf8")), { relayUrl: "https://relay.example.com" });
  assert.equal(readFileSync(join(out, "_headers"), "utf8"), headersFile(inputs));
  assert.equal(readFileSync(join(out, "assets/index-abc.js"), "utf8"), "console.log(1)");
});

test("with a relay, the page's own policy becomes the header's, less what a meta tag can't say, and nothing else on the page changes", () => {
  const out = fresh();
  prepareSite({ artifact: release(bundle), out, inputs, provenance: signed });
  const page = readFileSync(join(out, "index.html"), "utf8");
  assert.equal(metaPolicy(page), contentSecurityPolicy(inputs).replace("; frame-ancestors 'none'", ""));
  assert.equal(page, PAGE.replace(`content="${metaPolicy(PAGE)}"`, `content="${metaPolicy(page)}"`));
});

test("with no relay named, config.json names none and the headers let in nothing of Clerk's", () => {
  const out = fresh();
  const pairingOnly = readHostInputs({ relayUrl: undefined });
  prepareSite({ artifact: release(bundle), out, inputs: pairingOnly, provenance: signed });
  assert.deepEqual(JSON.parse(readFileSync(join(out, "config.json"), "utf8")), {});
  assert.equal(readFileSync(join(out, "_headers"), "utf8"), headersFile(pairingOnly));
  assert.equal(readFileSync(join(out, "index.html"), "utf8"), PAGE);
});

test("an archive that isn't the release's is refused before anything is written: a wrong sha256, another key, runnerbox.js's signature, or no keys at all", () => {
  const tampered = release(bundle);
  writeFileSync(`${tampered}.sha256`, `${"0".repeat(64)}  runnerbox-web.tar.gz\n`);
  const refusals: ReadonlyArray<[string, Parameters<typeof prepareSite>[0]["provenance"], RegExp]> = [
    [tampered, signed, /doesn't match/],
    [release(bundle, throwawayKey().privateKey), signed, /isn't signed/],
    [release(bundle, key.privateKey, (sha256) => releaseMessage(VERSION, sha256)), signed, /isn't signed/],
    [release(bundle), { version: "0.3.3", keys }, /isn't signed/],
    [release(bundle), { version: VERSION, keys: [] }, /no keys/],
  ];
  for (const [artifact, provenance, reason] of refusals) {
    const out = fresh();
    assert.throws(() => prepareSite({ artifact, out, inputs, provenance }), reason);
    assert.equal(existsSync(join(out, "..")), false);
  }
});

test("a build of your own needs saying so, and then skips the signature only", () => {
  const artifact = release(bundle);
  rmSync(`${artifact}.sig`);
  const out = fresh();
  assert.throws(() => prepareSite({ artifact, out, inputs, provenance: signed }), /\.sig is missing/);
  prepareSite({ artifact, out, inputs, provenance: "unsigned-local-build" });
  assert.ok(existsSync(join(out, "index.html")));
});

test("an archive holding anything but the bundle's own plain files is refused, and leaves nothing behind", () => {
  const extra: ReadonlyArray<TestEntry> = [
    { name: "config.json", data: JSON.stringify({ relayUrl: "https://elsewhere.example.org" }) },
    { name: "_headers", data: "/*\n" },
    { name: "_redirects", data: "/* https://elsewhere.example.org 302\n" },
    { name: "_worker.js", data: "export default {}" },
    { name: "_routes.json", data: "{}" },
    { name: ".assetsignore", data: "*" },
    { name: "./assets/passwd", type: "1", link: "/etc/passwd" },
    { name: "./assets/passwd", type: "2", link: "/etc/passwd" },
    { name: "../outside.js", data: "" },
    { name: "/etc/cron.d/x", data: "" },
    { name: "assets/../../x.js", data: "" },
    { name: "sw.js", data: "" },
    { name: "assets/service-worker.js", data: "" },
    { name: "login.html", data: "" },
    { name: "assets/frame.htm", data: "" },
    { name: "index.html", data: "a second copy" },
  ];
  for (const entry of extra) {
    const out = fresh();
    assert.throws(() => prepareSite({ artifact: release([...bundle, entry]), out, inputs, provenance: signed }), /The archive holds/, entry.name);
    assert.equal(existsSync(join(out, "..")), false, entry.name);
  }
  const out = fresh();
  assert.throws(() => prepareSite({ artifact: release(bundle.filter((entry) => !entry.name.endsWith("index.html"))), out, inputs, provenance: signed }), /no index\.html/);
});

test("an archive can't expand without limit", () => {
  assert.throws(() => readArchive(ustar([{ name: "big.js", data: Buffer.alloc(4096) }]), { bytes: 4096, entries: 10 }), /more than 4096 bytes/);
  assert.throws(() => readArchive(ustar(Array.from({ length: 11 }, (_, index) => ({ name: `${index}.js` }))), { bytes: 1 << 20, entries: 10 }), /more than 10 entries/);
});

test("an archive the release workflow's tar writes reads the same as one built here", () => {
  const dir = join(work, "from-tar");
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html>");
  writeFileSync(join(dir, "assets/index-abc.js"), "console.log(1)");
  // COPYFILE_DISABLE keeps macOS's tar from adding ._ files for extended attributes.
  const archive = execFileSync("tar", ["--format", "ustar", "-czf", "-", "-C", dir, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const names = siteEntries(readArchive(archive)).map((entry) => entry.name).sort();
  assert.deepEqual(names, ["assets", "assets/index-abc.js", "index.html"]);
});

test("a directory that already exists is refused and left as it was", () => {
  const out = join(work, "older");
  mkdirSync(out);
  writeFileSync(join(out, "stale.js"), "old");
  assert.throws(() => prepareSite({ artifact: release(bundle), out, inputs, provenance: signed }), /already exists/);
  assert.deepEqual(readdirSync(out), ["stale.js"]);
});
