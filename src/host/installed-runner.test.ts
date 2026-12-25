import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installedRunner } from "./installed-runner.ts";

test("a host install's runner is the pinned version only when its archive is the pinned one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "installed-runner-"));
  try {
    const archive = join(dir, "actions-runner.tar.gz");
    await writeFile(archive, "runner");
    const sha256 = createHash("sha256").update("runner").digest("hex");
    const release = { version: "2.339.1", sha256, earlier: {} };
    assert.deepEqual(await installedRunner(archive, release), { name: "runner", version: "2.339.1", pinned: "2.339.1" });
    assert.deepEqual(await installedRunner(archive, { version: "2.339.1", sha256: "0".repeat(64), earlier: { "2.338.2": sha256 } }), { name: "runner", version: "2.338.2", pinned: "2.339.1" }, "an earlier pin's archive");
    assert.deepEqual(await installedRunner(archive, { ...release, sha256: "0".repeat(64) }), { name: "runner", version: null, pinned: "2.339.1" }, "an archive no pin knows");
    assert.deepEqual(await installedRunner(join(dir, "missing.tar.gz"), release), { name: "runner", version: null, pinned: "2.339.1" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
