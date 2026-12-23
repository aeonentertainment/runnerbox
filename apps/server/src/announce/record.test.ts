import assert from "node:assert/strict";
import { test } from "node:test";
import { avahiName } from "./hostFacts.ts";
import { announceRecord } from "./record.ts";

test("the record says the machine's name, that it is runnerbox's SSH, and its format, and nothing else", () => {
  assert.deepEqual(announceRecord("example.lan"), { name: "example", port: 22, txt: { v: "1" } });
});

test("a name SSH couldn't reach as <name>.local, or localhost, announces nothing", () => {
  for (const name of ["", "-example", "example-", "ex ample", "exa_mple", "x".repeat(64), "example's", "localhost", "LocalHost.localdomain"]) assert.equal(announceRecord(name), null, name);
});

test("Avahi's own name for this machine is read from its answer, and anything else is none", () => {
  assert.equal(avahiName("+ 2 0 example.local\n"), "example");
  assert.equal(avahiName("+ 2 0 example-2.local\n"), "example-2");
  assert.equal(avahiName("- Timeout reached\n"), null);
  assert.equal(avahiName("+ 2 0 example.lan\n"), null);
  assert.equal(avahiName(""), null);
});
