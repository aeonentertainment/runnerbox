import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { ALL_SCOPES, MCP_SCOPES } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { startTestServer } from "../testing/testServer.ts";

// Making and removing a link, against a stand-in relay's link routes.

const RELAY = "https://relay.example.com";
const ORG = { kind: "org", id: "org_example" } as const;
const reason = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? "ok" : Cause.pretty(exit.cause));

// A relay's link routes, answering a link with what `answer` gives for the owner the machine
// signed: that owner, or none, as a relay older than owners would. It keeps what the machine sent,
// and answers an unlink with `unlinkStatus`.
async function fakeLinkRelay(answer: (signedOwner: unknown) => Record<string, unknown>, unlinkStatus = 200) {
  const { publicKey } = await generateSigningKeyPair();
  const seen: { path: string; body: Record<string, unknown> }[] = [];
  let environment = "";
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>;
    const path = request.url ?? "";
    seen.push({ path, body });
    const json = (value: unknown, status = 200) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/v1/config") return json({ relayIssuer: RELAY, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop" });
    if (path === "/v1/link/challenge") return json({ challenge: "challenge", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (path === "/v1/unlink") return json(unlinkStatus === 200 ? { ok: true } : { error: "internal_error" }, unlinkStatus);
    if (path === "/v1/link") {
      const claims = JSON.parse(Buffer.from(String(body.proof).split(".")[1] ?? "", "base64url").toString()) as { owner?: unknown };
      return json({ environmentId: environment, httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "not-a-real-connector-token", relayIssuer: RELAY, relayPublicKey: publicKey, ...answer(claims.owner) });
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    seen,
    // The environment the relay answers for, as the real one learns it from the proof.
    answerFor: (environmentId: string) => void (environment = environmentId),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// A server not yet linked, and relays that answer for it.
async function unlinkedServer(...relays: ReadonlyArray<Awaited<ReturnType<typeof fakeLinkRelay>>>) {
  const server = await startTestServer();
  const { environmentId } = (await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string };
  for (const relay of relays) relay.answerFor(environmentId);
  const link = async (relayUrl: string, input: { owner?: typeof ORG; userId?: string } = {}) =>
    reason(await Effect.runPromise(Effect.exit(server.cloudLink.link({ relayUrl, accessToken: "token", userId: input.userId ?? "user_admin", tunnelPort: server.tunnelPort, ...(input.owner === undefined ? {} : { owner: input.owner, policy: { membersOnly: true, githubAccounts: ["owner"] } }) }))));
  return { server, link, state: () => Effect.runPromise(server.cloudLink.state) };
}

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
  const stuck = await fakeLinkRelay(() => ({ cloudUserId: "user_other" }), 500);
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
