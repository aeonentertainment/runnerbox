import assert from "node:assert/strict";
import { test } from "node:test";
import { plansAction, type PlansPlace } from "./plansAction.ts";

const person = { kind: "user" as const, id: "user_alice" };
const org = { kind: "org" as const, id: "org_one" };
const clerk = (activeOrganization: { id: string; managesBilling: boolean } | null): PlansPlace => ({ kind: "clerk", activeOrganization: activeOrganization && { ...activeOrganization, name: "Example Org" } });
const desktop = (plansUrl: string | null): PlansPlace => ({ kind: "link", plansUrl });

test("no plans action anywhere when no plan would raise the cap", () => {
  for (const place of [clerk(null), clerk({ id: org.id, managesBilling: true }), desktop("https://example.com/plans")]) {
    assert.equal(plansAction({ owner: person }, place), null);
    assert.equal(plansAction({ owner: org }, place), null);
  }
});

test("on the hosted page, the person's own plan is on their account's Billing tab", () => {
  assert.equal(plansAction({ owner: person, plansUpTo: 10 }, clerk(null)), "account");
  assert.equal(plansAction({ owner: person, plansUpTo: 10 }, clerk({ id: org.id, managesBilling: false })), "account");
});

test("on the hosted page, an organization's plan is offered only while it's active in Clerk and the person may manage its billing", () => {
  assert.equal(plansAction({ owner: org, plansUpTo: 25 }, clerk({ id: org.id, managesBilling: true })), "organization");
  assert.equal(plansAction({ owner: org, plansUpTo: 25 }, clerk({ id: org.id, managesBilling: false })), null);
  assert.equal(plansAction({ owner: org, plansUpTo: 25 }, clerk({ id: "org_other", managesBilling: true })), null);
  assert.equal(plansAction({ owner: org, plansUpTo: 25 }, clerk(null)), null);
});

test("on the desktop, any owner gets the relay's plans page, only where the relay names one", () => {
  assert.equal(plansAction({ owner: person, plansUpTo: 10 }, desktop("https://example.com/plans")), "link");
  assert.equal(plansAction({ owner: org, plansUpTo: 25 }, desktop("https://example.com/plans")), "link");
  assert.equal(plansAction({ owner: org, plansUpTo: 25 }, desktop(null)), null);
});
