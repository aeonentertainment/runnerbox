import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { labelIn } from "./image-command.ts";
import { builtByRunnerbox, imagesUsed } from "./runnerbox-images.ts";

test("runnerbox-base is always built, and the images on it only when a kind starts from one, by name or in its FROM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "runnerbox-images-"));
  try {
    await writeFile(join(dir, "Dockerfile"), "FROM runnerbox-dev:latest\nRUN true\n");
    const names = async (images: Parameters<typeof imagesUsed>[0]) => (await imagesUsed(images)).map(({ name }) => name);
    assert.deepEqual(await names([{ image: "ghcr.io/example/ci:1" }]), ["runnerbox-base"]);
    assert.deepEqual(await names([{ image: "runnerbox-base-docker" }, { image: { name: "app", context: `/${dir.replace(/^\//, "")}` } }]), ["runnerbox-base", "runnerbox-base-docker", "runnerbox-dev"]);
    assert.deepEqual(await names([{ image: "runnerbox-dev:2024" }]), ["runnerbox-base"], "another tag of one is someone else's image");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("only a label naming the image itself says runnerbox built it, so one built FROM runnerbox-base doesn't pass for it", () => {
  assert.equal(builtByRunnerbox("runnerbox-base", "runnerbox-base@0.3.2"), true);
  assert.equal(builtByRunnerbox("runnerbox-dev", "runnerbox-base@0.3.2"), false);
  assert.equal(builtByRunnerbox("runnerbox-base", "<no value>"), false);
});

test("only Docker saying there's no such image counts as absent; an unlabelled image reads as no label, and any other answer stops", async () => {
  const vm = { host: "ci@vm", keyFile: "/key", knownHostsFile: "/known" };
  const answering = (text: string) => async () => `${text}\n`;
  assert.equal(await labelIn(vm, "runnerbox-base", answering("absent")), null);
  assert.equal(await labelIn(vm, "runnerbox-base", answering("label ")), "", "an image built by hand, with no label");
  assert.equal(await labelIn(vm, "runnerbox-base", answering("label runnerbox-base@0.3.2")), "runnerbox-base@0.3.2");
  await assert.rejects(labelIn(vm, "runnerbox-base", answering("error Cannot connect to the Docker daemon")), /so nothing was changed/);
});
