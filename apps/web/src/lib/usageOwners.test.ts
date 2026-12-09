import assert from "node:assert/strict";
import { test } from "node:test";
import { usageOwners } from "./usageOwners.ts";

const own = { owner: { kind: "user" as const, id: "user_alice" } };
const org = (id: string) => ({ owner: { kind: "org" as const, id } });

test("the person's own account always has a meter, and each organization with a link one, however many links it has", () => {
  assert.deepEqual(usageOwners([], null), [null]);
  assert.deepEqual(usageOwners([own, org("org_one"), org("org_two"), org("org_one"), {}], null), [null, "org_one", "org_two"]);
});

test("the hosted page's active organization has a meter before it links anything, and only once", () => {
  assert.deepEqual(usageOwners([own], "org_new"), [null, "org_new"]);
  assert.deepEqual(usageOwners([org("org_one")], "org_one"), [null, "org_one"]);
});
