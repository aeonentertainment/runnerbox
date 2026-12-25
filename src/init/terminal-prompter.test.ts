import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createTerminalPrompter } from "./terminal-prompter.ts";

// A pipe in, as from a script, and what was written out.
function piped(lines: string, yes = false) {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (chunk: Buffer) => (written += chunk.toString()));
  input.end(lines);
  const prompter = createTerminalPrompter({ input, output, yes });
  return { prompter, written: () => written };
}

test("from a pipe, each question reads a line, an empty one takes the suggestion, and a pipe that ended takes the rest", async () => {
  const { prompter, written } = piped("owner/name\n\nn\n");
  assert.equal(await prompter.ask("Which repository?", "other/repo"), "owner/name");
  assert.equal(await prompter.ask("Label?", "linux-box"), "linux-box");
  assert.equal(await prompter.confirm("Run it?", true), false);
  assert.equal(await prompter.ask("How many?", "2"), "2");
  assert.match(written(), /Which repository\? \[other\/repo\] /);
});

test("with --yes, only secrets read a line", async () => {
  const { prompter } = piped("the-token\n", true);
  assert.equal(await prompter.ask("Label?", "linux-box"), "linux-box");
  assert.equal(await prompter.confirm("Run it?", false), true);
  assert.equal(await prompter.secret("Token: "), "the-token");
});
