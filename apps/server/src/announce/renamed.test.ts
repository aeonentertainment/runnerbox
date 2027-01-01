import assert from "node:assert/strict";
import { test } from "node:test";
import { responderRenamed } from "./renamed.ts";

const renamed = (hostName: string | null, responderName: string | null, responder: "avahi" | "mdnsresponder" | null = "avahi") => responderRenamed({ hostName, responderName, responder });

test("a responder answering for the host name with a number it added says so, ignoring case and all but the first label", () => {
  assert.deepEqual(renamed("example", "example-2"), { name: "example-2", usual: "example", responder: "avahi" });
  assert.deepEqual(renamed("Example.lan", "EXAMPLE-12"), { name: "example-12", usual: "example", responder: "avahi" });
  assert.deepEqual(renamed("example", "example-3", "mdnsresponder"), { name: "example-3", usual: "example", responder: "mdnsresponder" });
  // A machine really named with a number has it added again.
  assert.deepEqual(renamed("example-2", "example-2-2"), { name: "example-2-2", usual: "example-2", responder: "avahi" });
});

test("a name the responder didn't number, or one that differs in any other way, says nothing", () => {
  for (const [hostName, responderName] of [
    ["example", "example"],
    ["example-2", "example-2"],
    ["example", "example-1"],
    ["example", "example-02"],
    ["example", "example-two"],
    ["example", "examples-2"],
    ["example", "other-2"],
    // As long as the host name, with a number after, but another name.
    ["example", "sampler-2"],
    ["example", "example2"],
    ["example.lan", "example-2.lan"],
    ["", "example-2"],
  ] as const) {
    assert.equal(renamed(hostName, responderName), null, `${hostName} / ${responderName}`);
  }
  assert.equal(renamed(null, "example-2"), null);
  assert.equal(renamed("example", null), null);
  assert.equal(renamed("example", "example-2", null), null);
});
