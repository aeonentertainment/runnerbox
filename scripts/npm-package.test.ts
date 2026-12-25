import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// A stand-in bundle that prints what a release build prints, so the test needn't build one.
const packageOf = (printed: string) => {
  const dir = mkdtempSync(join(tmpdir(), "runnerbox-npm-"));
  const bundle = join(dir, "runnerbox.js");
  writeFileSync(bundle, `console.log(${JSON.stringify(printed)});\n`);
  execFileSync(process.execPath, ["scripts/npm-package.ts", bundle, join(dir, "npm")], { stdio: "pipe" });
  return dir;
};

test("the package carries the bundle as the runnerbox command, at the version and repository it prints", () => {
  const dir = packageOf("1.2.3 (releases from owner/name)");
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "npm", "package.json"), "utf8"));
    assert.equal(manifest.name, "runnerbox");
    assert.equal(manifest.version, "1.2.3");
    assert.deepEqual(manifest.bin, { runnerbox: "runnerbox.js" });
    assert.equal(manifest.engines.node, ">=22.19");
    assert.equal(manifest.repository.url, "git+https://github.com/owner/name.git");
    const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: join(dir, "npm"), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    assert.deepEqual(packed[0].files.map((file: { path: string }) => file.path).toSorted(), ["LICENSE", "README.md", "THIRD_PARTY_NOTICES.md", "package.json", "runnerbox.js"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a bundle that doesn't print a version makes no package", () => {
  assert.throws(() => packageOf("Usage: something else"));
});
