import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const listen = async (handle: Parameters<typeof createServer>[1]) => {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};

test("the turn's token goes straight to /mcp, never through a proxy the environment names", async () => {
  const proxied: Array<string> = [];
  const proxy = await listen((req, res) => {
    proxied.push(`${req.method} ${req.url} ${req.headers.authorization ?? ""}`);
    res.statusCode = 502;
    res.end();
  });
  proxy.server.on("connect", (req, socket) => {
    proxied.push(`CONNECT ${req.url}`);
    socket.end();
  });
  const reached: Array<string> = [];
  const mcp = await listen((req, res) => {
    reached.push(req.headers.authorization ?? "");
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }));
  });
  try {
    const module = fileURLToPath(new URL("./mcpTools.ts", import.meta.url));
    const script = `const { mcpTools } = await import(${JSON.stringify(module)}); await mcpTools({ url: ${JSON.stringify(`${mcp.url}/mcp`)}, token: "TURN-TOKEN" }, new AbortController().signal).list();`;
    const env = { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxy.url, http_proxy: proxy.url, NO_PROXY: "", no_proxy: "" };
    const code = await new Promise<number | null>((resolve) => spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: "ignore" }).on("exit", resolve));
    assert.equal(code, 0);
    assert.deepEqual(proxied, []);
    assert.ok(reached.length > 0 && reached.every((header) => header === "Bearer TURN-TOKEN"));
  } finally {
    for (const { server } of [proxy, mcp]) {
      server.closeAllConnections();
      server.close();
    }
  }
});
