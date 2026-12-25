import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientPlatform } from "@runnerbox/client-runtime";
import { browserPlatform } from "./browser.ts";
import { choosePlatform } from "./choosePlatform.ts";

const serve = (body: string, status = 200) => async () => new Response(body, { status, headers: { "content-type": "application/json" } });

test("the desktop bridge wins, without asking for config.json", async () => {
  const bridge: ClientPlatform = { catalog: { list: async () => [], save: async () => {}, remove: async () => {} } };
  const choice = await choosePlatform(bridge, () => assert.fail("config.json was fetched"), false);
  assert.equal(choice.kind, "desktop");
  assert.equal(choice.platform, bridge);
});

test("a config.json naming a relay makes it the hosted app, with Connect and nothing it can't offer", async () => {
  const { kind, platform } = await choosePlatform(undefined, serve(JSON.stringify({ relayUrl: "https://relay.example.com" })), false);
  assert.equal(kind, "hosted");
  assert.equal((await platform.connect?.status())?.relayUrl, "https://relay.example.com");
  assert.equal(platform.connect?.signIn, undefined);
  assert.equal(platform.connect?.connectSlack, undefined);
  assert.equal(platform.ssh, undefined);
  assert.equal(platform.updates, undefined);
});

test("a config.json naming no relay makes it the hosted app that only pairs by address, with no Connect", async () => {
  const { kind, platform } = await choosePlatform(undefined, serve("{}"), false);
  assert.equal(kind, "hosted");
  assert.equal(platform.connect, undefined);
  assert.notEqual(platform.pairingKeys, undefined);
});

test("a config.json saying its own server served it, with anything else beside it, is refused", async () => {
  const { kind } = await choosePlatform(undefined, serve(JSON.stringify({ self: true, relayUrl: "https://relay.example.com" })), false, "http://127.0.0.1:4517");
  assert.equal(kind, "refused");
});

test("no config.json on the dev server is today's dev platform", async () => {
  const choice = await choosePlatform(undefined, serve("not found", 404), true);
  assert.deepEqual(choice, { kind: "dev", platform: browserPlatform });
});

test("a 404 outside the dev server is refused, never the platform that keeps tokens in local storage", async () => {
  const { kind, platform } = await choosePlatform(undefined, serve("not found", 404), false);
  assert.equal(kind, "refused");
  assert.notEqual(platform, browserPlatform);
});

test("a config.json that isn't as expected is refused, with a platform that reaches nothing", async () => {
  const unexpected = [
    serve("<!doctype html><html></html>"),
    serve(JSON.stringify({ relayUrl: "http://relay.example.com" })),
    serve(JSON.stringify({ relayUrl: "javascript:alert(1)" })),
    serve(JSON.stringify({ relayUrl: "https://user:pass@relay.example.com" })),
    serve(JSON.stringify({ relayUrl: "https://relay.example.com", extra: true })),
    serve(JSON.stringify({ relayUrl: "https://relay.example.com" }), 500),
    () => Promise.reject(new TypeError("network")),
  ];
  for (const fetchConfig of unexpected) {
    const { kind, platform } = await choosePlatform(undefined, fetchConfig, true);
    assert.equal(kind, "refused");
    assert.deepEqual(Object.keys(platform), ["catalog"]);
  }
});
