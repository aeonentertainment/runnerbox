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
    const pinned = { version: "2.339.1", sha256: createHash("sha256").update("runner").digest("hex") };
    assert.deepEqual(await installedRunner(archive, pinned), { name: "runner", version: "2.339.1" });
    assert.deepEqual(await installedRunner(archive, { ...pinned, sha256: "0".repeat(64) }), { name: "runner", version: null }, "an archive from an older setup");
    assert.deepEqual(await installedRunner(join(dir, "missing.tar.gz"), pinned), { name: "runner", version: null });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
