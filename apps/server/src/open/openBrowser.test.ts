import assert from "node:assert/strict";
import { test } from "node:test";
import { openBrowser } from "./openBrowser.ts";

test("a browser command that fails, or isn't there, counts as no browser, so the link is printed", async () => {
  assert.equal(await openBrowser("http://127.0.0.1:1/", { BROWSER: "/usr/bin/true" }), true);
  assert.equal(await openBrowser("http://127.0.0.1:1/", { BROWSER: "/usr/bin/false" }), false);
  assert.equal(await openBrowser("http://127.0.0.1:1/", { BROWSER: "/nonexistent/browser" }), false);
  assert.equal(await openBrowser("http://127.0.0.1:1/", {}, "linux"), false, "Linux with no display");
});
