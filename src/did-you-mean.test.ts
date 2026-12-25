import assert from "node:assert/strict";
import { test } from "node:test";
import { closest } from "./did-you-mean.ts";

const commands = ["report", "summary", "serve", "setup", "pair", "up", "vm", "host"];

test("a typo, a swap or the start of a command finds it", () => {
  assert.equal(closest("reprot", commands), "report");
  assert.equal(closest("sumary", commands), "summary");
  assert.equal(closest("Report", commands), "report");
  assert.equal(closest("summ", commands), "summary");
  assert.equal(closest("sinse", ["since", "since", "job"]), "since");
});

test("nothing close suggests nothing, and short names need a closer match", () => {
  assert.equal(closest("deploy", commands), null);
  assert.equal(closest("ab", commands), null);
  assert.equal(closest("se", commands), null);
});
