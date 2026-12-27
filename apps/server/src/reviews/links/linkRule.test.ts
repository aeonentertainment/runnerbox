import assert from "node:assert/strict";
import { test } from "node:test";
import { linkRefused, type Visibility } from "./linkRule.ts";

const allowed = (reviewed: Visibility, linked: Visibility, sameReaders: boolean) => linkRefused({ repo: "owner/name", visibility: reviewed }, { repo: "owner/lib", visibility: linked }, sameReaders) === null;

test("a public repository may always be linked, one that isn't never to a public one, and two that aren't only on the owner's word", () => {
  for (const reviewed of ["public", "private", "internal"] as const) assert.equal(allowed(reviewed, "public", false), true, reviewed);
  for (const linked of ["private", "internal"] as const) assert.equal(allowed("public", linked, true), false, linked);
  for (const [reviewed, linked] of [["private", "private"], ["private", "internal"], ["internal", "private"], ["internal", "internal"]] as const) {
    assert.deepEqual([allowed(reviewed, linked, false), allowed(reviewed, linked, true)], [false, true], `${reviewed} ${linked}`);
  }
});
