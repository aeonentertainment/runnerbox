import assert from "node:assert/strict";
import { test } from "node:test";
import { currentPage } from "./currentPage.ts";

test("a path that starts with // stays on the page's own origin", () => {
  for (const pathname of ["//evil.example/settings/connections", "/settings/connections"]) {
    const page = new URL(currentPage({ origin: "https://app.example.com", pathname, search: "?tab=1" }));
    assert.equal(page.origin, "https://app.example.com");
    assert.equal(page.search, "?tab=1");
  }
});
