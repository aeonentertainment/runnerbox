import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { DESCRIPTOR_PATH } from "@runnerbox/contracts";
import { packApp, unpackApp } from "../web/appArchive.ts";
import { startTestServer } from "../testing/testServer.ts";

const files = new Map([
  ["index.html", new TextEncoder().encode("<!doctype html><title>runnerbox</title>")],
  ["assets/index-abc123.js", new TextEncoder().encode("console.log(1)")],
  ["favicon.svg", new TextEncoder().encode("<svg/>")],
]);

// A GET sent as a browser would, with any Host, since fetch can't set one.
const get = (port: number, path: string, host = `127.0.0.1:${port}`) =>
  new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    sent.on("error", reject);
    sent.end();
  });

test("the archive gives back every file as it went in", () => {
  const back = unpackApp(packApp(files));
  assert.deepEqual([...back.keys()], [...files.keys()]);
  for (const [path, bytes] of files) assert.deepEqual(Buffer.from(back.get(path) ?? []), Buffer.from(bytes), path);
});

test("serve answers its app at a loopback address only, by exact name, under a strict policy", async () => {
  const server = await startTestServer({ webApp: files });
  try {
    const page = await get(server.port, "/");
    assert.equal(page.status, 200);
    assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
    assert.match(String(page.headers["content-security-policy"]), /connect-src 'self'/);
    assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/);
    assert.equal(page.headers["cache-control"], "no-cache");
    assert.equal((await get(server.port, "/runs?repo=owner/name")).body, page.body, "an app route gets the page");
    assert.equal((await get(server.port, "/", `localhost:${server.port}`)).status, 200);

    const script = await get(server.port, "/assets/index-abc123.js");
    assert.equal(script.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(script.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(script.headers["x-content-type-options"], "nosniff");

    const config = await get(server.port, "/config.json");
    assert.deepEqual(JSON.parse(config.body), { self: true });

    for (const path of ["/api/nothing", "/.well-known/nothing", "/assets/missing.js", "/../package.json", "/assets/..%2F..%2Fpackage.json", "/%2e%2e/%2e%2e/package.json", "/index.html/x.js"]) {
      assert.equal((await get(server.port, path)).status, 404, path);
    }
    // A name pointed at 127.0.0.1 by someone else's DNS, or the machine's address on a network.
    for (const host of [`rebound.example:${server.port}`, `192.168.1.20:${server.port}`, `127.0.0.1.rebound.example:${server.port}`]) {
      const refused = await get(server.port, "/", host);
      assert.equal(refused.status, 421, `Host: ${host}`);
      assert.doesNotMatch(refused.body, /doctype/);
    }
    // The routes it already had still answer.
    assert.equal((await get(server.port, DESCRIPTOR_PATH)).status, 200);
  } finally {
    await server.close();
  }
});

test("a server without the app built in says how to build it", async () => {
  const server = await startTestServer({ webApp: null });
  try {
    const page = await get(server.port, "/");
    assert.equal(page.status, 404);
    assert.match(page.body, /pnpm --filter @runnerbox\/web build/);
  } finally {
    await server.close();
  }
});
