import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { readHostInputs } from "./hostInputs.ts";
import { prepareSite } from "./prepareSite.ts";
import { headersFile } from "./securityHeaders.ts";

const work = mkdtempSync(join(tmpdir(), "runnerbox-web-"));
after(() => rmSync(work, { recursive: true, force: true }));
const inputs = readHostInputs({ relayUrl: "https://relay.example.com", clerkFrontendApi: "clerk.example.com", tunnelDomain: "example.net" });
let made = 0;

// An archive as the release workflow makes it, from a directory holding `files`, with its sha256
// beside it.
function release(files: Record<string, string>, links: Record<string, string> = {}) {
  const dir = join(work, `bundle-${++made}`);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(dir, name));
  const artifact = join(work, `runnerbox-web-${made}.tar.gz`);
  execFileSync("tar", ["-czf", artifact, "-C", dir, "."]);
  writeFileSync(`${artifact}.sha256`, `${createHash("sha256").update(readFileSync(artifact)).digest("hex")}  runnerbox-web.tar.gz\n`);
  return artifact;
}
const bundle = { "index.html": "<!doctype html>", "assets/index-abc.js": "console.log(1)" };

test("a verified bundle becomes a directory with the bundle as built, the relay's config.json and the headers", () => {
  const out = join(work, "site");
  prepareSite({ artifact: release(bundle), out, inputs });
  assert.deepEqual(readdirSync(out, { recursive: true }).sort(), ["_headers", "assets", "assets/index-abc.js", "config.json", "index.html"]);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "config.json"), "utf8")), { relayUrl: "https://relay.example.com" });
  assert.equal(readFileSync(join(out, "_headers"), "utf8"), headersFile(inputs));
  assert.equal(readFileSync(join(out, "assets/index-abc.js"), "utf8"), "console.log(1)");
});

test("an archive that doesn't match its sha256 is refused before anything is written", () => {
  const artifact = release(bundle);
  writeFileSync(`${artifact}.sha256`, `${"0".repeat(64)}  runnerbox-web.tar.gz\n`);
  const out = join(work, "tampered");
  assert.throws(() => prepareSite({ artifact, out, inputs }), /doesn't match its sha256/);
  assert.equal(existsSync(out), false);
});

test("a bundle with its own config.json or headers, a link, or no index.html is refused, and leaves nothing behind", () => {
  const refused = [
    release({ ...bundle, "config.json": JSON.stringify({ relayUrl: "https://elsewhere.example.org" }) }),
    release({ ...bundle, _headers: "/*\n" }),
    release(bundle, { "assets/passwd": "/etc/passwd" }),
    release({ "assets/index-abc.js": "" }),
  ];
  for (const [index, artifact] of refused.entries()) {
    const out = join(work, `refused-${index}`);
    assert.throws(() => prepareSite({ artifact, out, inputs }), artifact);
    assert.equal(existsSync(out), false, artifact);
  }
});

test("a directory that already exists is refused and left as it was", () => {
  const out = join(work, "older");
  mkdirSync(out);
  writeFileSync(join(out, "stale.js"), "old");
  assert.throws(() => prepareSite({ artifact: release(bundle), out, inputs }), /already exists/);
  assert.deepEqual(readdirSync(out), ["stale.js"]);
});
