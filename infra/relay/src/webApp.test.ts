import assert from "node:assert/strict";
import { test } from "node:test";
import { webAppOrigins } from "./webApp.ts";

test("web app origins are read as exact origins, so a trailing slash or path still matches Clerk's azp", () => {
  assert.deepEqual(webAppOrigins("https://app.example.com/, http://localhost:5173  https://app.example.com/path http://[::1]:5173"), [
    "https://app.example.com",
    "http://localhost:5173",
    "https://app.example.com",
    "http://[::1]:5173",
  ]);
  // Plain http only on loopback, and nothing that isn't an http(s) URL.
  assert.deepEqual(webAppOrigins("http://app.example.com,app.example.com,javascript:alert(1),,null"), []);
});
