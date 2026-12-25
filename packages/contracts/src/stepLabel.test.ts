import assert from "node:assert/strict";
import { test } from "node:test";
import { stepLabel } from "./stepLabel.ts";

test("a step's full commit pin is dropped and a tag is kept", () => {
  assert.equal(stepLabel("Run actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd"), "Run actions/checkout");
  assert.equal(stepLabel("Run actions/setup-node@v4"), "Run actions/setup-node@v4");
  assert.equal(stepLabel("Run pnpm test"), "Run pnpm test");
});
