import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { LinkLimitAnswer } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import { ORG, org, setUp } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// Link caps with paid plans: the free cap, a plan's from Clerk Billing past it, and the operator's
// override. See testing/organizationRelay.ts for who's who; Alice is the organization's admin.

const PLANS = "user:plus=5, org:team=6";
const ALICE = { kind: "user", id: "user_alice" } as const;
const isLinkLimit = Schema.is(LinkLimitAnswer);

async function relay(options: { plans?: string } = { plans: PLANS }) {
  const db = sqliteD1();
  const relay = await setUp({ ...options, db });
  // Links the owner already holds, made straight in the store as an earlier cap allowed.
  const seed = async (owner: { kind: "user" | "org"; id: string }, count: number) => {
    for (let index = 0; index < count; index++) {
      await relay.store.claimLink({ owner_id: owner.id, owner_kind: owner.kind, linked_by: "user_alice", environment_id: `held-${owner.id}-${index}`, label: "held", environment_public_key: "key", http_base_url: "https://held.example.net" }, 100);
    }
  };
  // A new machine's link, as `linked`, or the cap it was refused at.
  const linkNew = async (environmentId: string, owner?: typeof org) => {
    const { status, body } = await relay.link("token-alice", environmentId, owner);
    if (status === 200) return "linked";
    assert.ok(isLinkLimit(body), `${status} ${JSON.stringify(body)}`);
    return body.maxLinks;
  };
  const override = (ownerId: string, maxLinks: number) => db.prepare("INSERT INTO link_limits (owner_id, max_links) VALUES (?, ?)").bind(ownerId, maxLinks).run();
  return { ...relay, seed, linkNew, override };
}

test("under the free cap a link never asks Clerk, whatever plans exist", async () => {
  const { clerk, linkNew } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  for (let index = 0; index < MAX_LINKS_PER_OWNER; index++) assert.equal(await linkNew(`env-${index}`), "linked");
  assert.equal(clerk.state.billingLookups, 0);
});

test("at the cap a paid plan raises it to the plan's number, for its own kind of owner only", async () => {
  const { clerk, seed, linkNew } = await relay();
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  await seed(org, MAX_LINKS_PER_OWNER);
  // Each holds the plan named for the other kind.
  clerk.subscribe(ALICE, [{ slug: "team", status: "active" }]);
  clerk.subscribe(org, [{ slug: "plus", status: "active" }]);
  assert.equal(await linkNew("env-a"), MAX_LINKS_PER_OWNER);
  assert.equal(await linkNew("env-b", org), MAX_LINKS_PER_OWNER);

  // A plan cancelled at period end still holds it; one past due doesn't, nor one yet to start.
  clerk.subscribe(ALICE, [{ slug: "free_user", status: "active" }, { slug: "plus", status: "canceled" }]);
  clerk.subscribe(org, [{ slug: "team", status: "past_due" }, { slug: "team", status: "upcoming" }]);
  assert.deepEqual([await linkNew("env-c"), await linkNew("env-d"), await linkNew("env-e")], ["linked", "linked", 5]);
  assert.equal(await linkNew("env-f", org), MAX_LINKS_PER_OWNER);

  // Alice's plan doesn't reach the organization she administers.
  clerk.subscribe(org, []);
  assert.equal(await linkNew("env-g", org), MAX_LINKS_PER_OWNER);
  clerk.subscribe(org, [{ slug: "team", status: "active" }]);
  assert.deepEqual([await linkNew("env-h", org), await linkNew("env-i", org), await linkNew("env-j", org), await linkNew("env-k", org)], ["linked", "linked", "linked", 6]);
});

test("when Clerk fails, hangs or answers nonsense, a link past the free cap is refused at it, never a 5xx", async () => {
  const { clerk, seed, linkNew } = await relay();
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  for (const failure of ["down", "error", "hang", "nonsense"] as const) {
    clerk.state.billing = failure;
    assert.equal(await linkNew(`env-${failure}`), MAX_LINKS_PER_OWNER, failure);
  }
  clerk.state.billing = "ok";
  assert.equal(await linkNew("env-back"), "linked");
});

test("the operator's override is the exact cap: below a plan it wins, 0 refuses any new link, and Clerk isn't asked", async () => {
  const { clerk, seed, linkNew, override } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await override(ALICE.id, 4);
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  assert.deepEqual([await linkNew("env-a"), await linkNew("env-b")], ["linked", 4]);
  await override(ORG, 0);
  assert.equal(await linkNew("env-c", org), 0);
  assert.equal(clerk.state.billingLookups, 0);
});

test("an owner over the cap relinks a machine they hold under its key without asking Clerk; another key is still a mismatch", async () => {
  const { clerk, seed, link, linkProof, call } = await relay();
  const held = await link("token-alice", "env-held");
  assert.equal(held.status, 200);
  await seed(ALICE, MAX_LINKS_PER_OWNER + 1);
  const relink = async (key: { publicKey: string; privateKey: string }) => {
    const challenge = (await call("token-alice", "POST", "/v1/link/challenge")).body.challenge;
    return call("token-alice", "POST", "/v1/link", { proof: await linkProof(key, "env-held", challenge) });
  };
  assert.equal((await relink(held.key)).status, 200);
  const other = await relink(await generateSigningKeyPair());
  assert.deepEqual([other.status, other.body.error], [409, "environment_key_mismatch"]);
  assert.equal(clerk.state.billingLookups, 0);
});

test("with no plans configured, Clerk is never asked", async () => {
  const { clerk, seed, linkNew } = await relay({});
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await seed(ALICE, MAX_LINKS_PER_OWNER);
  assert.equal(await linkNew("env-a"), MAX_LINKS_PER_OWNER);
  assert.equal(clerk.state.billingLookups, 0);
});

test("concurrent new links at a raised cap can't pass it", async () => {
  const { clerk, seed, linkNew, store } = await relay();
  clerk.subscribe(org, [{ slug: "team", status: "active" }]);
  await seed(org, MAX_LINKS_PER_OWNER);
  const outcomes = await Promise.all(Array.from({ length: 6 }, (_, index) => linkNew(`env-${index}`, org)));
  assert.deepEqual(outcomes.toSorted(), [6, 6, 6, "linked", "linked", "linked"]);
  assert.equal((await store.linksForOwners([ORG])).length, 6);
});
