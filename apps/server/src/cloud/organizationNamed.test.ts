import assert from "node:assert/strict";
import { test } from "node:test";
import { organizationNamed } from "./organizationNamed.ts";

const administered = [
  { owner: { kind: "org", id: "org_one" }, name: "example" },
  { owner: { kind: "org", id: "org_two" }, name: "example" },
  { owner: { kind: "org", id: "org_three" }, name: "other" },
] as const;

test("--org picks by ID, or by a name only one organization has, and lists every match for a shared name", () => {
  assert.deepEqual(organizationNamed(administered, "org_two"), { kind: "org", id: "org_two" });
  assert.deepEqual(organizationNamed(administered, "other"), { kind: "org", id: "org_three" });
  assert.throws(() => organizationNamed(administered, "example"), /More than one[^]*example \(org_one\)\n {2}example \(org_two\)/);
  assert.throws(() => organizationNamed(administered, "missing"), /aren't an admin of an organization named missing/);
});
