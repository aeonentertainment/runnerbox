import assert from "node:assert/strict";
import { test } from "node:test";
import { LinkUsage, type Owner } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { DISPLAY_LOOKUPS_PER_10_SECONDS, DISPLAY_LOOKUPS_PER_OWNER_PER_MINUTE, MAX_LINKS_PER_OWNER, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE } from "./linkCaps.ts";
import { MEMBERSHIP_LOOKUPS_PER_10_SECONDS } from "./ownerAccess.ts";
import { org, setUp, stillClock } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// GET /v1/link-usage: one owner's links and the cap a new claim would be held to. See
// testing/organizationRelay.ts for who's who; Alice is the organization's admin, Bob a member and
// Carol an outsider.

const ALICE = { kind: "user", id: "user_alice" } as const;
const decode = Schema.decodeUnknownSync(LinkUsage);
// More than any lookup budget allows, so a key counted this far is spent for every budget.
const PAST_EVERY_BUDGET = Math.max(PLAN_LOOKUPS_PER_OWNER_PER_MINUTE, MEMBERSHIP_LOOKUPS_PER_10_SECONDS, DISPLAY_LOOKUPS_PER_OWNER_PER_MINUTE, DISPLAY_LOOKUPS_PER_10_SECONDS) + 1;

// `plans` is PLAN_LINK_LIMITS, or null for none.
async function relay(plans: string | null = "user:plus=5,user:max=8,org:team=6", options: { clerk?: boolean } = {}) {
  const db = sqliteD1();
  const relay = await setUp({ now: stillClock(), db, ...options, ...(plans === null ? {} : { plans }) });
  const seed = async (owner: Owner, count: number) => {
    for (let index = 0; index < count; index++) {
      await relay.store.claimLink({ owner_id: owner.id, owner_kind: owner.kind, linked_by: "user_alice", environment_id: `held-${owner.id}-${index}`, label: "held", environment_public_key: "key", http_base_url: "https://held.example.net" }, 100);
    }
  };
  const ask = (token: string, owner?: typeof org) => relay.call(token, "GET", `/v1/link-usage${owner ? `?org=${owner.id}` : ""}`);
  // The usage the relay answers `token` for its own account, or `owner`, without the owner.
  const usage = async (token = "token-alice", owner?: typeof org) => {
    const { status, body } = await ask(token, owner);
    assert.equal(status, 200, JSON.stringify(body));
    const { owner: answered, ...rest } = decode(body);
    assert.deepEqual(answered, owner ?? { kind: "user", id: `user_${token.slice(6)}` });
    return rest;
  };
  const override = (ownerId: string, maxLinks: number) => db.prepare("INSERT INTO link_limits (owner_id, max_links) VALUES (?, ?)").bind(ownerId, maxLinks).run();
  // Counts `times` lookups under a budget's key, as other requests would have.
  const spend = async (key: string, windowMs: number, times = PAST_EVERY_BUDGET) => {
    for (let index = 0; index < times; index++) await relay.store.countWithin(key, windowMs, times);
  };
  return { ...relay, seed, ask, usage, override, spend };
}

test("a free owner is told the free cap and how far a plan for its kind goes; a paid one its plan's cap", async () => {
  const { clerk, seed, usage } = await relay();
  await seed(ALICE, 2);
  assert.deepEqual(await usage(), { used: 2, limit: MAX_LINKS_PER_OWNER, plansUpTo: 8 });
  assert.deepEqual(await usage("token-alice", org), { used: 0, limit: MAX_LINKS_PER_OWNER, plansUpTo: 6 });

  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  clerk.subscribe(org, [{ slug: "team", status: "active" }]);
  assert.deepEqual(await usage(), { used: 2, limit: 5, plansUpTo: 8 });
  assert.deepEqual(await usage("token-alice", org), { used: 0, limit: 6 });
});

test("the operator's override is the limit, 0 included, with no plan lookup and no pointer to plans", async () => {
  const { clerk, usage, override } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await override(ALICE.id, 0);
  await override(org.id, 2);
  assert.deepEqual(await usage(), { used: 0, limit: 0 });
  assert.deepEqual(await usage("token-alice", org), { used: 0, limit: 2 });
  assert.equal(clerk.state.billingLookups, 0);
});

test("when Clerk fails, hangs or answers nonsense, the limit is null, never a guess", async () => {
  const { clerk, usage } = await relay();
  for (const failure of ["down", "error", "hang", "nonsense"] as const) {
    clerk.state.billing = failure;
    assert.deepEqual(await usage(), { used: 0, limit: null }, failure);
  }
});

test("without PLAN_LINK_LIMITS every owner has the free cap and Clerk is never asked about plans", async () => {
  const { clerk, usage } = await relay(null);
  assert.deepEqual(await usage(), { used: 0, limit: MAX_LINKS_PER_OWNER });
  assert.deepEqual(await usage("token-alice", org), { used: 0, limit: MAX_LINKS_PER_OWNER });
  assert.equal(clerk.state.billingLookups, 0);
});

test("an organization's usage is its members' alone, refused as every organization route refuses", async () => {
  const { seed, usage, ask, spend } = await relay();
  await seed(org, 1);
  assert.equal((await usage("token-bob", org)).used, 1);
  assert.deepEqual(await ask("token-carol", org), { status: 403, body: { error: "not_a_member" } });

  // With membership lookups spent, organizations can't be read, but the person's own account needs no lookup.
  await spend("membership-all", 10_000);
  assert.deepEqual(await ask("token-bob", org), { status: 503, body: { error: "membership_unavailable" } });
  assert.equal((await usage("token-bob")).used, 0);

  const withoutOrganizations = await relay(undefined, { clerk: false });
  assert.deepEqual(await withoutOrganizations.ask("token-alice", org), { status: 403, body: { error: "organizations_not_configured" } });
});

test("asking for one's own usage, however often, spends nothing a paid owner's next link needs", async () => {
  const { clerk, seed, usage, link, spend } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  // The claim's budgets, each one lookup from spent.
  await spend(`plan-lookup:${ALICE.id}`, 60_000, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE - 1);
  await spend("membership-all", 10_000, MEMBERSHIP_LOOKUPS_PER_10_SECONDS - 1);
  for (let index = 0; index < DISPLAY_LOOKUPS_PER_OWNER_PER_MINUTE; index++) assert.equal((await usage()).limit, 5);
  assert.equal((await usage()).limit, null);
  // Display budgets spent past anything a claim allows, so a claim drawing on them would fail.
  await spend(`plan-display:${ALICE.id}`, 60_000);
  await spend("plan-display-all", 10_000);
  assert.equal((await usage()).limit, null);
  assert.equal((await link("token-alice", "env-new")).status, 200);
});

test("with a claim's budgets spent, the person's own usage still reads plans", async () => {
  const { clerk, seed, usage, link, spend } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  await spend(`plan-lookup:${ALICE.id}`, 60_000);
  await spend("membership-all", 10_000);
  assert.deepEqual(await usage(), { used: MAX_LINKS_PER_OWNER, limit: 5, plansUpTo: 8 });
  const refused = await link("token-alice", "env-new");
  assert.deepEqual([refused.status, refused.body.maxLinks], [403, MAX_LINKS_PER_OWNER]);
});

test("with the relay-wide display budget spent, the limit reads null and a claim still looks plans up", async () => {
  const { clerk, seed, usage, link, spend } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  await spend("plan-display-all", 10_000, DISPLAY_LOOKUPS_PER_10_SECONDS);
  assert.equal((await usage()).limit, null);
  assert.equal((await link("token-alice", "env-new")).status, 200);
});
