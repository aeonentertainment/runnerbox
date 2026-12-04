import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ALL_SCOPES, MCP_SCOPES } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { fakeLinkRelay, unlinkedServer } from "../testing/linkRelay.ts";

// Making and removing a link, against a stand-in relay's link routes.

const ORG = { kind: "org", id: "org_example" } as const;
test("the machine signs the organization it means to join, and undoes a link the relay made for anyone else", async () => {
  const honest = await fakeLinkRelay((signedOwner) => ({ cloudUserId: ORG.id, owner: signedOwner, linkedBy: "user_admin" }));
  const older = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const machine = await unlinkedServer(honest, older);
  try {
    // A relay older than owners links the person instead: the machine unlinks it and keeps nothing.
    assert.match(await machine.link(older.url, { owner: ORG }), /another owner than the one asked for, so the link was undone/);
    assert.deepEqual(older.seen.map((request) => request.path), ["/v1/config", "/v1/link/challenge", "/v1/link", "/v1/unlink"]);
    assert.deepEqual(older.seen[1]?.body, { owner: ORG });
    assert.equal(await machine.state(), null);

    assert.equal(await machine.link(honest.url, { owner: ORG }), "ok");
    const state = await machine.state();
    assert.deepEqual([state?.cloudUserId, state?.owner, state?.linkedBy], [ORG.id, ORG, "user_admin"]);
    assert.deepEqual(await Effect.runPromise(machine.server.cloudLink.policy), { relayUrl: honest.url, owner: ORG, membersOnly: true, githubAccounts: ["owner"] });
  } finally {
    await Promise.all([machine.server.close(), honest.close(), older.close()]);
  }
});

test("a personal link is kept only for the signed-in user's own ID, stores that owner, and starts members-only without bounds", async () => {
  const asOrg = await fakeLinkRelay(() => ({ cloudUserId: ORG.id }));
  const asOther = await fakeLinkRelay(() => ({ cloudUserId: "user_other" }));
  const honest = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const machine = await unlinkedServer(asOrg, asOther, honest);
  try {
    // An organization's ID for a personal link would read back as the organization's.
    assert.match(await machine.link(asOrg.url), /another owner than the one asked for/);
    assert.match(await machine.link(asOther.url), /another owner than the one asked for/);
    assert.equal(await machine.state(), null);

    assert.equal(await machine.link(honest.url), "ok");
    assert.deepEqual((await machine.state())?.owner, { kind: "user", id: "user_admin" });
    // The bounds are written before the link, members-only when none were given.
    const bounds = JSON.parse(await readFile(join(machine.server.stateDir, ".server", "connect-policy.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual([bounds.membersOnly, bounds.githubAccounts, bounds.linkedAt], [true, [], (await machine.state())?.linkedAt]);
  } finally {
    await Promise.all([machine.server.close(), asOrg.close(), asOther.close(), honest.close()]);
  }
});

test("a linked machine refuses another link, and a failed undo says what it left behind", async () => {
  const honest = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const stuck = await fakeLinkRelay(() => ({ cloudUserId: "user_other" }), { "/v1/unlink": { status: 500, body: { error: "internal_error" } } });
  const machine = await unlinkedServer(honest, stuck);
  try {
    assert.match(await machine.link(stuck.url), /undoing that failed: the relay still holds that link and its tunnel. Nothing was saved on this machine/);
    assert.equal(await machine.state(), null);

    assert.equal(await machine.link(honest.url), "ok");
    const linked = await machine.state();
    const asked = honest.seen.length;
    assert.match(await machine.link(honest.url), /already linked. Run `runnerbox unlink` first/);
    assert.equal(honest.seen.length, asked, "the relay wasn't asked anything");
    assert.deepEqual(await machine.state(), linked);
  } finally {
    await Promise.all([machine.server.close(), honest.close(), stuck.close()]);
  }
});

test("linking and unlinking end every Connect session and credential, and leave sessions paired on the machine", async () => {
  const honest = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  const machine = await unlinkedServer(honest);
  const auth = machine.server.auth;
  // A key-bound session and an unredeemed key-bound credential, as Connect leaves them.
  const connectSession = async () => {
    const { code } = await Effect.runPromise(auth.createPairingCode(MCP_SCOPES, { proofKeyThumbprint: "thumbprint" }));
    const { token } = await Effect.runPromise(auth.pair({ code, label: "connect", proofKeyThumbprint: "thumbprint" }));
    const waiting = (await Effect.runPromise(auth.createPairingCode(MCP_SCOPES, { proofKeyThumbprint: "thumbprint" }))).code;
    return { token, waiting };
  };
  const live = (token: string) => Effect.runPromise(auth.authenticate(token, "client", "thumbprint")).then((session) => session !== undefined);
  const redeemable = (code: string) => Effect.runPromise(Effect.exit(auth.pair({ code, label: "connect", proofKeyThumbprint: "thumbprint" }))).then(Exit.isSuccess);
  try {
    const { code } = await machine.server.createPairingCode(ALL_SCOPES);
    const paired = (await Effect.runPromise(auth.pair({ code, label: "app" }))).token;

    const before = await connectSession();
    assert.equal(await machine.link(honest.url), "ok");
    assert.deepEqual([await live(before.token), await redeemable(before.waiting)], [false, false]);

    const during = await connectSession();
    await Effect.runPromise(machine.server.cloudLink.unlink);
    assert.deepEqual([await live(during.token), await redeemable(during.waiting)], [false, false]);
    assert.equal(await Effect.runPromise(auth.authenticate(paired, "client")).then((session) => session !== undefined), true);
  } finally {
    await Promise.all([machine.server.close(), honest.close()]);
  }
});
