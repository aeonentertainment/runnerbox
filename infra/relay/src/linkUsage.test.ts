import assert from "node:assert/strict";
import { test } from "node:test";
import { LinkUsageAnswer, type Owner } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { DISPLAY_LOOKUPS_PER_OWNER_PER_MINUTE, MAX_LINKS_PER_OWNER, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE } from "./linkCaps.ts";
import { MEMBERSHIP_LOOKUPS_PER_10_SECONDS } from "./ownerAccess.ts";
import { org, setUp } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// GET /v1/link-usage: each owner's links and the cap a new claim would be held to. See
// testing/organizationRelay.ts for who's who; Alice is the organization's admin, Carol an outsider.

const ALICE = { kind: "user", id: "user_alice" } as const;
const decode = Schema.decodeUnknownSync(LinkUsageAnswer);

// `plans` is PLAN_LINK_LIMITS, or null for none.
async function relay(plans: string | null = "user:plus=5,user:max=8,org:team=6", options: { clerk?: boolean } = {}) {
  const db = sqliteD1();
  const relay = await setUp({ db, ...options, ...(plans === null ? {} : { plans }) });
  const seed = async (owner: Owner, count: number) => {
    for (let index = 0; index < count; index++) {
      await relay.store.claimLink({ owner_id: owner.id, owner_kind: owner.kind, linked_by: "user_alice", environment_id: `held-${owner.id}-${index}`, label: "held", environment_public_key: "key", http_base_url: "https://held.example.net" }, 100);
    }
  };
  // The usage the relay answers `token`, by owner ID, without the owner.
  const usage = async (token = "token-alice") => {
    const { status, body } = await relay.call(token, "GET", "/v1/link-usage");
    assert.equal(status, 200, JSON.stringify(body));
    const answer = decode(body);
    return Object.fromEntries(answer.owners.map(({ owner, ...rest }) => [owner.id, rest]));
  };
  const override = (ownerId: string, maxLinks: number) => db.prepare("INSERT INTO link_limits (owner_id, max_links) VALUES (?, ?)").bind(ownerId, maxLinks).run();
  return { ...relay, seed, usage, override };
}

test("a free owner is told the free cap and how far a plan for its kind goes; a paid one its plan's cap", async () => {
  const { clerk, seed, usage } = await relay();
  await seed(ALICE, 2);
  assert.deepEqual(await usage(), { [ALICE.id]: { used: 2, limit: MAX_LINKS_PER_OWNER, plansUpTo: 8 }, [org.id]: { used: 0, limit: MAX_LINKS_PER_OWNER, plansUpTo: 6 } });

  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  clerk.subscribe(org, [{ slug: "team", status: "active" }]);
  assert.deepEqual(await usage(), { [ALICE.id]: { used: 2, limit: 5, plansUpTo: 8 }, [org.id]: { used: 0, limit: 6 } });
});

test("the operator's override is the limit, 0 included, with no plan lookup and no pointer to plans", async () => {
  const { clerk, usage, override } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await override(ALICE.id, 0);
  await override(org.id, 2);
  assert.deepEqual(await usage(), { [ALICE.id]: { used: 0, limit: 0 }, [org.id]: { used: 0, limit: 2 } });
  assert.equal(clerk.state.billingLookups, 0);
});

test("when Clerk fails, hangs or answers nonsense, the limit is null, never a guess", async () => {
  const { clerk, usage } = await relay();
  for (const failure of ["down", "error", "hang", "nonsense"] as const) {
    clerk.state.billing = failure;
    assert.deepEqual((await usage())[ALICE.id], { used: 0, limit: null }, failure);
  }
});

test("without PLAN_LINK_LIMITS every owner has the free cap and Clerk is never asked about plans", async () => {
  const { clerk, usage } = await relay(null);
  assert.deepEqual(await usage(), { [ALICE.id]: { used: 0, limit: MAX_LINKS_PER_OWNER }, [org.id]: { used: 0, limit: MAX_LINKS_PER_OWNER } });
  assert.equal(clerk.state.billingLookups, 0);
});

test("an organization's usage is shown only to its members", async () => {
  const { seed, usage } = await relay();
  await seed(org, 1);
  assert.deepEqual(Object.keys(await usage("token-carol")), ["user_carol"]);
  assert.equal((await usage("token-bob"))[org.id]?.used, 1);
});

test("showing usage spends its own lookup budget, so a client asking in a loop can't stop a paid owner linking", async () => {
  // Without organizations, so only plan lookups touch the budgets.
  const { clerk, seed, usage, link, store } = await relay(undefined, { clerk: false });
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  // The claim's budgets, each one lookup from spent.
  for (let index = 1; index < PLAN_LOOKUPS_PER_OWNER_PER_MINUTE; index++) await store.countWithin(`plan-lookup:${ALICE.id}`, 60_000, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE);
  for (let index = 1; index < MEMBERSHIP_LOOKUPS_PER_10_SECONDS; index++) await store.countWithin("membership-all", 10_000, MEMBERSHIP_LOOKUPS_PER_10_SECONDS);
  for (let index = 0; index < DISPLAY_LOOKUPS_PER_OWNER_PER_MINUTE; index++) assert.equal((await usage())[ALICE.id]?.limit, 5);
  assert.equal((await usage())[ALICE.id]?.limit, null);
  assert.equal((await link("token-alice", "env-new")).status, 200);
});

test("with the budget claims and memberships share spent, usage still reads plans, for the person's own links", async () => {
  const { clerk, call, store } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  for (let index = 0; index < MEMBERSHIP_LOOKUPS_PER_10_SECONDS; index++) await store.countWithin("membership-all", 10_000, MEMBERSHIP_LOOKUPS_PER_10_SECONDS);
  const answer = decode((await call("token-alice", "GET", "/v1/link-usage")).body);
  assert.deepEqual(answer, { owners: [{ owner: ALICE, used: 0, limit: 5, plansUpTo: 8 }], organizationsUnavailable: true });
});
