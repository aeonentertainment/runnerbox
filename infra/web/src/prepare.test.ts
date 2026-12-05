import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("./prepare.ts", import.meta.url));

test("a flag older releases took is refused by name, before anything is read", () => {
  for (const args of [["--tunnel-domain", "example.net"], ["--clerk-frontend-api=clerk.example.com"]]) {
    const run = spawnSync(process.execPath, [script, "--artifact", "missing.tar.gz", "--unsigned-local-build", ...args], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /no longer exist/);
  }
});
