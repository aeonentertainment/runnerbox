import assert from "node:assert/strict";
import { test } from "node:test";
import { announceRecord } from "./record.ts";

test("the record says the machine's name, that it is runnerbox's SSH, and its format, and nothing else", () => {
  assert.deepEqual(announceRecord("example.lan", true), { name: "example", hostname: "example-runnerbox", port: 22, txt: { v: "1" } });
});

test("with no system responder the record's own address records answer for the machine's name", () => {
  assert.equal(announceRecord("example", false)?.hostname, "example");
});

test("a name SSH couldn't reach as <name>.local announces nothing", () => {
  for (const name of ["", "-example", "example-", "ex ample", "exa_mple", "x".repeat(64), "example's"]) assert.equal(announceRecord(name, true), null, name);
});

test("a long name keeps its own address name within one DNS label", () => {
  const record = announceRecord("x".repeat(63), true);
  assert.ok(record !== null && record.hostname.length <= 63);
});
