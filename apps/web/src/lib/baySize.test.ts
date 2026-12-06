import assert from "node:assert/strict";
import { test } from "node:test";
import { baySize } from "./baySize.ts";

const machine = (runners: number) => ({ install: { runners: Array.from({ length: runners }) } });

test("bays stay regular up to 12 runners a machine, and every machine goes compact once one has more", () => {
  assert.equal(baySize([machine(12), machine(2), { install: null }]), "regular");
  assert.equal(baySize([machine(13), machine(2)]), "compact");
});
