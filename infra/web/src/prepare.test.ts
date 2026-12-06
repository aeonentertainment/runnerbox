import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { ustar } from "./testing/ustar.ts";

const script = fileURLToPath(new URL("./prepare.ts", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "runnerbox-prepare-"));
after(() => rmSync(work, { recursive: true, force: true }));
const prepare = (...args: ReadonlyArray<string>) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", cwd: work });

test("a flag older releases took is refused by name, before anything is read", () => {
  const one = prepare("--artifact", "missing.tar.gz", "--unsigned-local-build", "--tunnel-domain", "example.net");
  assert.equal(one.status, 1);
  assert.match(one.stderr, /^--tunnel-domain no longer exists: .* Leave it out/);
  const both = prepare("--artifact", "missing.tar.gz", "--unsigned-local-build", "--clerk-frontend-api=clerk.example.com", "--tunnel-domain", "example.net");
  assert.equal(both.status, 1);
  assert.match(both.stderr, /^--clerk-frontend-api and --tunnel-domain no longer exist: .* Leave them out/);
});

test("an unknown flag is named in one line with the usage, not a stack", () => {
  const run = prepare("--artifact", "missing.tar.gz", "--unsigned-local-build", "--relay-url", "https://relay.example.com");
  assert.equal(run.status, 1);
  assert.match(run.stderr, /'--relay-url'/);
  assert.match(run.stderr, /^Usage: /m);
  assert.doesNotMatch(run.stderr, /ERR_PARSE_ARGS|\n\s+at /);
});

test("a site prepared with no relay says it pairs by address only, and one with a relay doesn't", () => {
  const artifact = join(work, "runnerbox-web.tar.gz");
  const page = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'" />`;
  const archive = ustar([{ name: "./", type: "5" }, { name: "./index.html", data: page }]);
  writeFileSync(artifact, archive);
  writeFileSync(`${artifact}.sha256`, `${createHash("sha256").update(archive).digest("hex")}  runnerbox-web.tar.gz\n`);
  const pairingOnly = prepare("--artifact", artifact, "--unsigned-local-build", "--out", join(work, "pairing-only"));
  assert.equal(pairingOnly.status, 0, pairingOnly.stderr);
  assert.match(pairingOnly.stdout, /pairs by address only, with no Runnerbox Connect\. Add --relay <url> for Connect\./);
  const withRelay = prepare("--artifact", artifact, "--unsigned-local-build", "--relay", "https://relay.example.com", "--out", join(work, "with-relay"));
  assert.equal(withRelay.status, 0, withRelay.stderr);
  assert.doesNotMatch(withRelay.stdout, /pairs by address only/);
  assert.match(withRelay.stdout, /is ready to deploy\./);
});
