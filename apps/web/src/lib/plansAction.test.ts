import assert from "node:assert/strict";
import { test } from "node:test";
import { plansAction, type PlansPlace } from "./plansAction.ts";

const person = { kind: "user" as const, id: "user_alice" };
const org = { kind: "org" as const, id: "org_one" };
const clerk = (...billing: string[]): PlansPlace => ({ kind: "clerk", billing });
const desktop = (plansUrl: string | null): PlansPlace => ({ kind: "link", plansUrl });

test("no plans action anywhere when no plan would raise the cap", () => {
  for (const place of [clerk(), clerk(org.id), desktop("https://example.com/plans")]) {
    assert.equal(plansAction({ owner: person, limit: 3 }, place), null);
    assert.equal(plansAction({ owner: org, limit: 3 }, place), null);
    // The operator's cap of 0, which no plan raises.
    assert.equal(plansAction({ owner: org, limit: 0, plansUpTo: 25 }, place), null);
  }
});

test("on the hosted page, the person's own plan is on their account's Billing tab", () => {
  assert.equal(plansAction({ owner: person, limit: 3, plansUpTo: 10 }, clerk()), "account");
});

test("on the hosted page, any organization whose billing the person may manage gets its Billing tab, and any other says to ask", () => {
  assert.equal(plansAction({ owner: org, limit: 3, plansUpTo: 25 }, clerk("org_other", org.id)), "organization");
  assert.equal(plansAction({ owner: org, limit: 3, plansUpTo: 25 }, clerk("org_other")), "ask");
  assert.equal(plansAction({ owner: org, limit: 3, plansUpTo: 25 }, clerk()), "ask");
});

test("on the desktop, any owner gets the relay's plans page, only where the relay names one", () => {
  assert.equal(plansAction({ owner: person, limit: 3, plansUpTo: 10 }, desktop("https://example.com/plans")), "link");
  assert.equal(plansAction({ owner: org, limit: 3, plansUpTo: 25 }, desktop("https://example.com/plans")), "link");
  assert.equal(plansAction({ owner: org, limit: 3, plansUpTo: 25 }, desktop(null)), null);
});
