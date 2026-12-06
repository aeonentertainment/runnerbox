import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardWriter } from "./clipboardWriter.ts";

test("the desktop page, which has no navigator.clipboard, copies through its bridge", async () => {
  const written: string[] = [];
  const write = clipboardWriter({ writeClipboard: async (text) => void written.push(text) }, undefined);
  await write?.("node runnerbox.js up");
  assert.deepEqual(written, ["node runnerbox.js up"]);
});

test("a page with neither a bridge nor navigator.clipboard can't copy, so its copy buttons hide", () => {
  assert.equal(clipboardWriter({}, undefined), undefined);
});
