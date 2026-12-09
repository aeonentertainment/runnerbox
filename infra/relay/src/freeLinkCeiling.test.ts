import assert from "node:assert/strict";
import { test } from "node:test";
import { FREE_LINK_CEILING_REACHED, LinkLimitAnswer } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { MAX_LINKS_PER_OWNER, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE } from "./linkCaps.ts";
import { setUp } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// The relay's free link ceiling: past it no new free link is made, while relinks, the operator's
// overrides and paid plans go on. See testing/organizationRelay.ts for who's who; Carol and Dave are
// free owners, and Alice holds a paid plan when a test says so.

const CEILING = 10;
const ALICE = { kind: "user", id: "user_alice" } as const;
const isLinkLimit = Schema.is(LinkLimitAnswer);

async function relay(options: { ceiling?: number } = { ceiling: CEILING }) {
  const db = sqliteD1();
  const relay = await setUp({ ...options, plans: "user:plus=5", db });
  // Other owners' links, made straight in the store, until the relay holds `total`.
  const fillTo = async (total: number) => {
    for (let held = await relay.store.countLinks(); held < total; held++) {
      await relay.store.claimLink({ owner_id: `user_filler_${held}`, owner_kind: "user", linked_by: `user_filler_${held}`, environment_id: `filler-${held}`, label: "filler", environment_public_key: "key", http_base_url: "https://filler.example.net" }, 1);
    }
  };
  // A new machine's link by `person` for themselves: `linked`, the error, or the cap a limit named.
  const linkNew = async (person: string, environmentId: string) => {
    const { status, body } = await relay.link(`token-${person}`, environmentId);
    if (status === 200) return "linked";
    if (isLinkLimit(body)) return body.maxLinks;
    assert.equal(status, FREE_LINK_CEILING_REACHED.status, JSON.stringify(body));
    return body.error;
  };
  const override = (ownerId: string, maxLinks: number) => db.prepare("INSERT INTO link_limits (owner_id, max_links) VALUES (?, ?)").bind(ownerId, maxLinks).run();
  return { ...relay, fillTo, linkNew, override };
}

test("below the ceiling a free owner links as before, and the link that reaches it is the last", async () => {
  const { fillTo, linkNew } = await relay();
  await fillTo(CEILING - 2);
  assert.deepEqual([await linkNew("carol", "env-a"), await linkNew("carol", "env-b")], ["linked", "linked"]);
  assert.equal(await linkNew("carol", "env-c"), FREE_LINK_CEILING_REACHED.error);
});

test("an owner at its own cap is told its cap, not the ceiling, since unlinking helps it", async () => {
  const { fillTo, linkNew } = await relay();
  for (let index = 0; index < MAX_LINKS_PER_OWNER; index++) assert.equal(await linkNew("carol", `env-${index}`), "linked");
  await fillTo(CEILING);
  assert.equal(await linkNew("carol", "env-next"), MAX_LINKS_PER_OWNER);
});

test("at the ceiling a machine already linked relinks under its key", async () => {
  const { fillTo, link, linkProof, call } = await relay();
  const held = await link("token-carol", "env-held");
  assert.equal(held.status, 200);
  await fillTo(CEILING);
  const challenge = (await call("token-carol", "POST", "/v1/link/challenge")).body.challenge;
  assert.equal((await call("token-carol", "POST", "/v1/link", { proof: await linkProof(held.key, "env-held", challenge) })).status, 200);
});

test("at the ceiling an owner the operator gave a cap links up to it", async () => {
  const { fillTo, linkNew, override } = await relay();
  await override("user_dave", 2);
  await fillTo(CEILING);
  assert.deepEqual([await linkNew("dave", "env-a"), await linkNew("dave", "env-b"), await linkNew("dave", "env-c")], ["linked", "linked", 2]);
});

test("at the ceiling an owner with a paid plan links up to its plan", async () => {
  const { clerk, fillTo, linkNew } = await relay();
  clerk.subscribe(ALICE, [{ slug: "plus", status: "active" }]);
  await fillTo(CEILING);
  const outcomes = [];
  for (let index = 0; index < 6; index++) outcomes.push(await linkNew("alice", `env-${index}`));
  assert.deepEqual(outcomes, ["linked", "linked", "linked", "linked", "linked", 5]);
});

test("at the ceiling a free owner under its cap asks Clerk at most as often as one at its cap does", async () => {
  const { clerk, fillTo, linkNew } = await relay();
  await fillTo(CEILING);
  for (let index = 0; index <= PLAN_LOOKUPS_PER_OWNER_PER_MINUTE; index++) assert.equal(await linkNew("carol", `env-${index}`), FREE_LINK_CEILING_REACHED.error);
  assert.equal(clerk.state.billingLookups, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE);
});

test("concurrent new links by free owners one short of the ceiling: exactly one is made", async () => {
  const { fillTo, linkNew, store } = await relay();
  await fillTo(CEILING - 1);
  const outcomes = await Promise.all(["alice", "bob", "carol", "dave", "erin"].map((person) => linkNew(person, `env-${person}`)));
  assert.deepEqual(outcomes.toSorted(), [...Array(4).fill(FREE_LINK_CEILING_REACHED.error), "linked"]);
  assert.equal(await store.countLinks(), CEILING);
});

test("with no ceiling set, the total is unbounded", async () => {
  const { fillTo, linkNew } = await relay({});
  await fillTo(CEILING * 5);
  assert.equal(await linkNew("carol", "env-a"), "linked");
});

test("the sweep reports the total and the ceiling, and warns from 80% of it", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const near = (CEILING * 4) / 5;
  const { relay: ceilinged, fillTo } = await relay();
  await fillTo(near - 1);
  assert.deepEqual((await ceilinged.sweep()).links, { total: near - 1, ceiling: CEILING, nearCeiling: false });
  assert.equal(warn.mock.callCount(), 0);
  await fillTo(near);
  assert.deepEqual((await ceilinged.sweep()).links, { total: near, ceiling: CEILING, nearCeiling: true });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [[JSON.stringify({ nearFreeLinkCeiling: { total: near, ceiling: CEILING } })]]);

  const { relay: unbounded } = await relay({});
  assert.deepEqual((await unbounded.sweep()).links, { total: 0, ceiling: null, nearCeiling: false });
});
