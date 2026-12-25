import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { RUNNER_RELEASE } from "./runner-release.ts";

test("host installs and the image pin the same runner", async () => {
  const dockerfile = await readFile(new URL("../../image/Dockerfile", import.meta.url), "utf8");
  assert.equal(/^ARG RUNNER_VERSION=(\S+)$/m.exec(dockerfile)?.[1], RUNNER_RELEASE.version);
});
