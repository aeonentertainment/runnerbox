import assert from "node:assert/strict";
import { test } from "node:test";
import { withLink, withoutLink } from "./reviewLinkChange.ts";

const lib = { repo: "owner/lib", id: 2, note: "The shared queue helpers.", sameReaders: true };
const docs = { repo: "owner/docs", id: 3, note: "", sameReaders: false };

test("a change keeps every other link as the server has it, tick included, and puts back none it no longer has", () => {
  // The page showed owner/docs too, but another session removed it before this change.
  assert.deepEqual(withLink([lib], { repo: "owner/infra", note: "", sameReaders: false }), [
    { repo: "owner/lib", note: "The shared queue helpers.", sameReaders: true },
    { repo: "owner/infra", note: "", sameReaders: false },
  ]);
  assert.deepEqual(withoutLink([lib, docs], 3), [{ repo: "owner/lib", note: "The shared queue helpers.", sameReaders: true }]);
  assert.deepEqual(withoutLink([lib], 3), [{ repo: "owner/lib", note: "The shared queue helpers.", sameReaders: true }]);
});

test("linking a name already linked, in any case, replaces that link rather than adding a second", () => {
  assert.deepEqual(withLink([lib, docs], { repo: "Owner/Lib", note: "Queue helpers.", sameReaders: true }), [
    { repo: "owner/docs", note: "", sameReaders: false },
    { repo: "Owner/Lib", note: "Queue helpers.", sameReaders: true },
  ]);
});
