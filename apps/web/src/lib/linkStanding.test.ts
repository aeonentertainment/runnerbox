import assert from "node:assert/strict";
import { test } from "node:test";
import { linkStanding } from "./linkStanding.ts";

const owner = { kind: "user" as const, id: "user_alice" };

test("a meter shows nothing until the relay gives both the count and the cap", () => {
  assert.equal(linkStanding(undefined), null);
  // An older relay, or one whose plan lookup failed just then.
  assert.equal(linkStanding(null), null);
  assert.equal(linkStanding({ owner, used: 2, limit: null }), null);
});

test("an owner at or past its cap is full, with the most a plan would give when one would", () => {
  assert.deepEqual(linkStanding({ owner, used: 2, limit: 3 }), { used: 2, limit: 3, full: false, plansUpTo: null });
  assert.deepEqual(linkStanding({ owner, used: 3, limit: 3, plansUpTo: 10 }), { used: 3, limit: 3, full: true, plansUpTo: 10 });
  // A lapsed plan keeps every link, so an owner can hold more than its cap.
  assert.equal(linkStanding({ owner, used: 5, limit: 3 })?.full, true);
});
