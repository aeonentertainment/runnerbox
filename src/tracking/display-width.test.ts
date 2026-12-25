import assert from "node:assert/strict";
import { test } from "node:test";
import { displayWidth, fitColumn } from "./display-width.ts";

test("matrix names cut to fit stay distinct, even when two pairs differ at the same place", () => {
  const names = ["build - x86_64-linux - node 20", "build - arm64-mac - node 20", "build - x86_64-mac - node 20", "build - arm64-windows - node 20", "build - x86_64-windows - node 20"];
  const fitted = fitColumn(names, 16);
  assert.equal(new Set(fitted).size, names.length, fitted.join(" | "));
  for (const cut of fitted) assert.ok(displayWidth(cut) <= 16, cut);
});
