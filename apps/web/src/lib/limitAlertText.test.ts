import assert from "node:assert/strict";
import { test } from "node:test";
import { limitAlertText } from "./limitAlertText.ts";

const at = (used: number, limit: number, plansUpTo: number | null = null) => ({ used, limit, full: used >= limit, plansUpTo });

test("an owner at its cap is told to unlink one, and offered a plan only where it can choose one", () => {
  assert.deepEqual(limitAlertText("Your account", at(3, 3), null), { title: "Your account is at its cap of 3 linked environments.", description: "Unlink one to link another." });
  assert.equal(limitAlertText("Your account", at(3, 3, 10), "account").description, "Unlink one, or choose a plan with up to 10.");
  assert.equal(limitAlertText("Example Org", at(3, 3, 25), "ask").description, "Unlink one, or ask whoever manages its billing for a plan with up to 25.");
  assert.equal(limitAlertText("Example Org", at(1, 1), null).title, "Example Org is at its cap of 1 linked environment.");
});

test("a cap of 0 says the owner may link none here, with nothing to unlink and no plan", () => {
  assert.deepEqual(limitAlertText("Example Org", at(0, 0), null), { title: "Example Org may link no environments on this relay.", description: null });
  assert.deepEqual(limitAlertText("Example Org", at(2, 0), null), { title: "Example Org may link no environments on this relay.", description: null });
});

test("an owner past its cap, as after a plan lapses, is told how many it holds and how many to unlink", () => {
  assert.deepEqual(limitAlertText("Your account", at(5, 3), null), { title: "Your account has 5 environments linked, over its cap of 3.", description: "Unlink 3 to link another." });
  assert.equal(limitAlertText("Your account", at(5, 3, 10), "account").description, "Unlink 3, or choose a plan with up to 10.");
});
