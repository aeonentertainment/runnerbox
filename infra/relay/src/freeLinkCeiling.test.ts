import assert from "node:assert/strict";
import { test } from "node:test";
import { FREE_LINK_CEILING_REACHED, LinkLimitAnswer } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { MAX_LINKS_PER_OWNER, PLAN_LOOKUPS_PER_OWNER_PER_MINUTE } from "./linkCaps.ts";
import { LINKS_PER_OWNER_PER_DAY } from "./relay.ts";
import { createStore, type D1Like } from "./store.ts";
import { interleavedD1, racingD1 } from "./testing/interleavedD1.ts";
import { setUp, stillClock } from "./testing/organizationRelay.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// The relay's free link ceiling: past it no new free link is made, while relinks, the operator's
// overrides and paid plans go on. See testing/organizationRelay.ts for who's who; Carol and Dave are
// free owners, and Alice holds a paid plan when a test says so.

const CEILING = 10;
const ALICE = { kind: "user", id: "user_alice" } as const;
const isLinkLimit = Schema.is(LinkLimitAnswer);

async function relay(options: { ceiling?: number; db?: D1Like } = { ceiling: CEILING }) {
  const { db = sqliteD1(), ...rest } = options;
  const relay = await setUp({ now: stillClock(), ...rest, plans: "user:plus=5", db });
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
  const unfill = (held: number) => relay.store.deleteLink({ ownerId: `user_filler_${held}`, environmentId: `filler-${held}` });
  return { ...relay, fillTo, unfill, linkNew, override };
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

test("a ceiling refusal gives the day's link slot back", async () => {
  const { fillTo, unfill, linkNew } = await relay();
  await fillTo(CEILING);
  for (let index = 0; index < LINKS_PER_OWNER_PER_DAY; index++) assert.equal(await linkNew("carol", `env-${index}`), FREE_LINK_CEILING_REACHED.error);
  await unfill(0);
  assert.equal(await linkNew("carol", "env-room"), "linked");
});

test("a refusal names the ceiling only if the relay is still full when it's read", async () => {
  const base = sqliteD1();
  // Once armed, Carol unlinks one of hers between the refused claim and the read naming its reason.
  let armed = false;
  let unlinkNext = false;
  const db = interleavedD1(base, async (sql) => {
    if (unlinkNext) await base.prepare("DELETE FROM links WHERE owner_id = 'user_carol' AND environment_id = 'env-0'").run();
    unlinkNext = armed && sql.includes("INSERT INTO links");
  });
  const store = createStore(db, Date.now);
  const claim = (ownerId: string, environmentId: string) =>
    store.claimLink({ owner_id: ownerId, owner_kind: "user", linked_by: ownerId, environment_id: environmentId, label: "example", environment_public_key: "key", http_base_url: "https://example.net" }, MAX_LINKS_PER_OWNER, CEILING);
  for (let index = 0; index < MAX_LINKS_PER_OWNER; index++) assert.equal(await claim("user_carol", `env-${index}`), "claimed");
  for (let index = MAX_LINKS_PER_OWNER; index < CEILING; index++) assert.equal(await claim(`user_filler_${index}`, "filler"), "claimed");
  armed = true;
  // Refused at her cap with the relay full; read after, she's under it and the relay isn't full.
  assert.equal(await claim("user_carol", "env-next"), "limit_reached");
});

test("concurrent new links by free owners one short of the ceiling: exactly one is made", async () => {
  const people = ["alice", "bob", "carol", "dave", "erin"];
  let racing = false;
  const { fillTo, linkNew, store } = await relay({ ceiling: CEILING, db: racingD1(sqliteD1(), people.length, () => racing) });
  await fillTo(CEILING - 1);
  racing = true;
  const outcomes = await Promise.all(people.map((person) => linkNew(person, `env-${person}`)));
  racing = false;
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

test("a count that fails leaves the total unknown and the sweep's work done", async () => {
  const db = interleavedD1(sqliteD1(), async (sql) => {
    if (sql.startsWith("SELECT COUNT(*) AS total FROM links")) throw new Error("D1 unavailable");
  });
  const { relay: ceilinged } = await relay({ ceiling: CEILING, db });
  const swept = await ceilinged.sweep();
  assert.deepEqual(swept.links, { total: null, ceiling: CEILING, nearCeiling: false });
  assert.equal(swept.teardowns.due, 0);
});
