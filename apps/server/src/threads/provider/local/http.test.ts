import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { LocalModelError } from "@runnerbox/contracts";
import { resolveTarget } from "./address.ts";
import { ollamaChat } from "./ollama.ts";

test("a character split across chunks arrives whole", async () => {
  const line = Buffer.from(`${JSON.stringify({ message: { content: "naïve 日本語 ok" }, done: true, done_reason: "stop" })}\n`);
  // One byte at a time, so every multi-byte character is split.
  const server = createServer(async (_, res) => {
    res.writeHead(200);
    for (const byte of line) {
      res.write(Buffer.from([byte]));
      await new Promise((resolve) => setImmediate(resolve));
    }
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const target = await resolveTarget(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, false);
    assert.ok(!(target instanceof LocalModelError));
    let text = "";
    for await (const chunk of ollamaChat({ target, apiKey: null }, false)({ model: "m", messages: [], tools: [], contextSize: 4096, maxTokens: 10 }, new AbortController().signal)) if (chunk._tag === "Text") text += chunk.text;
    assert.equal(text, "naïve 日本語 ok");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
