import assert from "node:assert/strict";
import { test } from "node:test";
import { foundRows } from "./foundRows.ts";

test("machines on the network come before the ssh config's hosts, and one the config names is the config's row alone", () => {
  assert.deepEqual(foundRows(["example.local", "example-2.local"], ["example", "other.example"]), [
    { host: "example-2.local", from: "network" },
    { host: "example", from: "config" },
    { host: "other.example", from: "config" },
  ]);
  assert.deepEqual(foundRows(["example.local"], ["Example.local"]), [{ host: "Example.local", from: "config" }]);
  assert.deepEqual(foundRows([], []), []);
});
