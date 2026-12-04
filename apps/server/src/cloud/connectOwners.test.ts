import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { issueTicket, openSession, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import { generateSigningKeyPair, type KeyPairPem, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { ALL_SCOPES, CONNECT_TYP, environmentAudience, UserId } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startTestServer } from "../testing/testServer.ts";

// The machine's side of organizations, against a stand-in relay that signs with a key of its own
// as the real one would, from the wire contracts. The relay in this repository doesn't link
// organizations yet; `infra/relay/src/connect.test.ts` runs a person's link against its real code.

const RELAY = "https://relay.example.com";
const ORG = { kind: "org", id: "org_example" } as const;
const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const linkFile = (relayPublicKey: string, owner: Record<string, unknown>) => ({
  relayUrl: RELAY,
  relayIssuer: RELAY,
  relayPublicKey,
  httpBaseUrl: "https://rbx-1.example.com",
  connectorToken: "not-a-real-connector-token",
  tunnelPort: 1,
  linkedAt: "2026-12-01T00:00:00.000Z",
  ...owner,
});

// GitHub with the App installed for two accounts: `owner` on owner/name, `someone` on someone/else.
async function fakeGitHub() {
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Bearer ${USER_TOKEN}`) return json(401, {});
    if (path.startsWith("/user/installations?")) return json(200, { installations: [{ id: 11, repository_selection: "selected", account: { login: "owner" } }, { id: 12, repository_selection: "selected", account: { login: "someone" } }] });
    if (path.startsWith("/user/installations/11/repositories?")) return json(200, { total_count: 1, repositories: [{ full_name: "owner/name" }] });
    if (path.startsWith("/user/installations/12/repositories?")) return json(200, { total_count: 1, repositories: [{ full_name: "someone/else" }] });
    if (path.includes("/pulls?")) return json(200, []);
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

// A server linked as `owner` describes, to a relay holding `keys`, signing relay requests to it.
async function linkedServer(keys: KeyPairPem, owner: Record<string, unknown>, apiBase = "http://127.0.0.1:9") {
  const server = await startTestServer({
    queue: { apiBase, app: TEST_APP, reportEnvPath: "/nonexistent/report.env", timing: TIMING },
    prepare: async (stateDir) => {
      await writeGitHubSession(stateDir);
      await writeFile(join(stateDir, ".server", "connect.json"), JSON.stringify(linkFile(keys.publicKey, owner)), { mode: 0o600 });
    },
  });
  const descriptor = (await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string; publicKey: string };
  const signed = (typ: string, claims: Record<string, unknown>) => {
    const now = Math.floor(Date.now() / 1000);
    return signJwt({ privateKey: keys.privateKey, typ, payload: { iss: RELAY, aud: environmentAudience(descriptor.environmentId), jti: crypto.randomUUID(), iat: now, exp: now + 120, environmentId: descriptor.environmentId, ...claims } });
  };
  const post = async (path: string, proof: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${server.tunnelBaseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ proof }) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const mint = async (key: ProofKey, claims: Record<string, unknown>) =>
    post("/api/connect/mint", await signed(CONNECT_TYP.mintRequest, { clientProofKeyThumbprint: key.thumbprint, cnf: { jkt: key.thumbprint }, nonce: crypto.randomUUID(), scope: ["environment:connect"], ...claims }));
  // A Connect session as the relay brokers one: minted for `claims`, then redeemed with the client's key.
  const connect = async (claims: Record<string, unknown>) => {
    const key = await createProofKey();
    const minted = await mint(key, claims);
    assert.equal(minted.status, 200, JSON.stringify(minted.body));
    const paired = await Effect.runPromise(pairWithCode(server.tunnelBaseUrl, String(minted.body.credential), "connect", prover(key)));
    const answer = await verifyJwt({ publicKey: descriptor.publicKey, token: String(minted.body.proof), typ: CONNECT_TYP.mintResponse, issuer: environmentAudience(descriptor.environmentId), audience: RELAY, now: Date.now() });
    return { key, token: paired.token, scopes: paired.scopes, answer };
  };
  return { server, signed, post, mint, connect };
}

const prover = (key: ProofKey) => (request: { method: string; url: string }) => createProof(key, request);
const reason = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? "ok" : Cause.pretty(exit.cause));

let relayKeys: KeyPairPem;
let github: Awaited<ReturnType<typeof fakeGitHub>>;
let org: Awaited<ReturnType<typeof linkedServer>>;

before(async () => {
  relayKeys = await generateSigningKeyPair();
  github = await fakeGitHub();
  org = await linkedServer(relayKeys, { cloudUserId: ORG.id, owner: ORG, linkedBy: "user_admin" }, github.apiBase);
});

after(async () => {
  await org.server.close();
  await github.close();
});

test("the relay's role picks a row of the machine's own table, and the signed answer says what was granted", async () => {
  const member = await org.connect({ sub: "user_member", owner: ORG, role: "member" });
  assert.deepEqual(member.scopes, ["history:read", "runners:read"]);
  const admin = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
  assert.deepEqual(admin.scopes, ["history:read", "runners:read", "reviews:configure"]);
  assert.deepEqual([admin.answer.memberId, admin.answer.owner, admin.answer.role, admin.answer.scopes], ["user_admin", ORG, "admin", ["history:read", "runners:read", "reviews:configure"]]);
  // A relay that names no role asks for a member, as it always did.
  assert.deepEqual((await org.connect({ sub: "user_member", owner: ORG })).scopes, ["history:read", "runners:read"]);
});

test("a mint for another owner, for a person rather than the organization, for a subject that isn't a user, or for a role the machine doesn't know is refused", async () => {
  const key = await createProofKey();
  const refusals = await Promise.all([
    org.mint(key, { sub: "user_member", owner: { kind: "org", id: "org_other" }, role: "member" }),
    // Without an owner the request is for `sub`'s own link, which this isn't.
    org.mint(key, { sub: "user_member", role: "member" }),
    org.mint(key, { sub: ORG.id, role: "admin" }),
    org.mint(key, { sub: "user_member", owner: { kind: "user", id: "user_member" }, role: "admin" }),
    org.mint(key, { sub: "not-a-user", owner: ORG, role: "member" }),
    org.mint(key, { sub: "user_member", owner: ORG, role: "owner" }),
  ]);
  assert.deepEqual(refusals.map((refusal) => refusal.status), [401, 401, 401, 401, 401, 401]);
});

test("members only caps an admin at a member's scopes, and says so in the answer", async () => {
  await Effect.runPromise(org.server.cloudLink.setPolicy({ membersOnly: true, githubAccounts: [] }));
  try {
    const capped = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
    assert.deepEqual([capped.scopes, capped.answer.role], [["history:read", "runners:read"], "member"]);
  } finally {
    await Effect.runPromise(org.server.cloudLink.setPolicy({ membersOnly: false, githubAccounts: [] }));
  }
});

test("a Connect admin turns reviews on only for an approved account, and a paired full session isn't limited", async () => {
  const admin = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
  const asAdmin = <A, E>(use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(org.server.tunnelBaseUrl, admin.token, prover(admin.key)), ({ client }) => Effect.exit(use(client)))));

  // None approved: nothing can be turned on through Connect.
  assert.match(reason(await asAdmin((client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }))), /hasn't approved that repository's account/);
  await Effect.runPromise(org.server.cloudLink.setPolicy({ membersOnly: false, githubAccounts: ["Owner"] }));
  try {
    assert.equal(reason(await asAdmin((client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }))), "ok");
    assert.match(reason(await asAdmin((client) => client["reviews.setRepo"]({ repo: "someone/else", review: true }))), /hasn't approved that repository's account/);
    assert.equal(reason(await asAdmin((client) => client["reviews.remember"]({ repo: "owner/name", text: "Generated files are fine." }))), "ok");
    // Memory and posting reach only what's already on.
    assert.match(reason(await asAdmin((client) => client["reviews.forget"]({ repo: "someone/else", id: "none" }))), /Reviews are off/);
    assert.match(reason(await asAdmin((client) => client["reviews.setPost"]({ repo: "someone/else", post: true }))), /Reviews are off/);

    // A device the owner paired, with access:write, turns on any repository the App is on.
    const { code } = await org.server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(org.server.baseUrl, code, "app"));
    const paired = await Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(org.server.baseUrl, token), ({ client }) => Effect.exit(client["reviews.setRepo"]({ repo: "someone/else", review: true })))));
    assert.equal(reason(paired), "ok");
    // Once on, a Connect admin can turn it off and forget its rules.
    assert.equal(reason(await asAdmin((client) => client["reviews.forget"]({ repo: "someone/else", id: "none" }))), "ok");
    assert.equal(reason(await asAdmin((client) => client["reviews.setRepo"]({ repo: "someone/else", review: false }))), "ok");
  } finally {
    await Effect.runPromise(org.server.cloudLink.setPolicy({ membersOnly: false, githubAccounts: [] }));
  }
});

test("a revoke ends the member's sessions granted before the change and closes their socket, and nothing more", async () => {
  const leaving = await org.connect({ sub: "user_leaving", owner: ORG, role: "admin" });
  const staying = await org.connect({ sub: "user_staying", owner: ORG, role: "member" });
  const revokeProof = await org.signed(CONNECT_TYP.revoke, { sub: "user_leaving", owner: ORG, changedAt: Math.floor(Date.now() / 1000) });
  const ticket = (session: { key: ProofKey; token: string }) => Effect.runPromise(issueTicket(org.server.tunnelBaseUrl, session.token, prover(session.key))).then(() => "ok", () => "refused");

  assert.equal((await org.post("/api/connect/revoke", revokeProof, { origin: "https://example.com" })).status, 403, "a browser page can't send one");
  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { closed } = yield* openSession(org.server.tunnelBaseUrl, leaving.token, prover(leaving.key));
        const revoked = yield* Effect.promise(() => org.post("/api/connect/revoke", revokeProof));
        const closedInTime = yield* closed.pipe(Effect.as(true), Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }));
        return { revoked, closedInTime };
      }),
    ),
  );
  assert.deepEqual(outcome.revoked, { status: 200, body: { revoked: 1 } });
  assert.equal(outcome.closedInTime, true, "the revoked member's socket closed");
  assert.deepEqual([await ticket(leaving), await ticket(staying)], ["refused", "ok"]);

  // The same proof again is refused, and a late one for an earlier change leaves a session minted since.
  assert.equal((await org.post("/api/connect/revoke", revokeProof)).status, 409);
  const back = await org.connect({ sub: "user_leaving", owner: ORG, role: "member" });
  const late = await org.signed(CONNECT_TYP.revoke, { sub: "user_leaving", owner: ORG, changedAt: Math.floor(Date.now() / 1000) - 60 });
  assert.deepEqual((await org.post("/api/connect/revoke", late)).body, { revoked: 0 });
  assert.equal(await ticket(back), "ok");

  // It names this link's owner, and a change no later than the proof itself.
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await org.post("/api/connect/revoke", await org.signed(CONNECT_TYP.revoke, { sub: "user_staying", owner: { kind: "org", id: "org_other" }, changedAt: now }))).status, 401);
  assert.equal((await org.post("/api/connect/revoke", await org.signed(CONNECT_TYP.revoke, { sub: "user_staying", owner: ORG, changedAt: now + 600 }))).status, 401);
  assert.equal(await ticket(staying), "ok");
});

test("an organization's link reads the same after a server a release older rewrote it, and that server refuses every member", async () => {
  const path = join(org.server.stateDir, ".server", "connect.json");
  const written = await readFile(path, "utf8");
  // The link file as a server from before owners reads it: only `cloudUserId`, which it compares
  // with each mint's `sub`. No member's ID is an organization's, so it mints nothing.
  const Before = Schema.Struct({ relayUrl: Schema.String, relayIssuer: Schema.String, relayPublicKey: Schema.String, cloudUserId: Schema.String, httpBaseUrl: Schema.String, connectorToken: Schema.String, tunnelPort: Schema.Int, linkedAt: Schema.String });
  const older = Schema.decodeUnknownSync(Schema.fromJsonString(Before))(written);
  assert.equal(older.cloudUserId, ORG.id);
  assert.equal(Schema.is(UserId)(older.cloudUserId), false);
  try {
    // What it writes back keeps only those keys: the owner reads again from the ID.
    await writeFile(path, JSON.stringify(older));
    assert.deepEqual((await org.connect({ sub: "user_admin", owner: ORG, role: "admin" })).scopes, ["history:read", "runners:read", "reviews:configure"]);
  } finally {
    await writeFile(path, written);
  }
});

test("a link from before owners is the person's own, who is an admin of it, and nobody else's", async () => {
  const keys = await generateSigningKeyPair();
  const personal = await linkedServer(keys, { cloudUserId: "user_alice" });
  try {
    assert.deepEqual((await personal.connect({ sub: "user_alice", role: "admin" })).scopes, ["history:read", "runners:read", "reviews:configure"]);
    // A relay from before roles names none: reading, as before.
    assert.deepEqual((await personal.connect({ sub: "user_alice" })).scopes, ["history:read", "runners:read"]);
    const key = await createProofKey();
    assert.equal((await personal.mint(key, { sub: "user_bob", role: "member" })).status, 401);
    assert.equal((await personal.mint(key, { sub: "user_alice", owner: { kind: "org", id: "org_alice" }, role: "member" })).status, 401);
    // A revoke is for an organization's members; a person's link has none.
    assert.equal((await personal.post("/api/connect/revoke", await personal.signed(CONNECT_TYP.revoke, { sub: "user_alice", owner: { kind: "org", id: "org_alice" }, changedAt: Math.floor(Date.now() / 1000) }))).status, 401);
  } finally {
    await personal.server.close();
  }
});

// A relay's link routes, answering a link with what `answer` gives for the owner the machine
// signed: that owner, or none, as a relay older than owners would. It keeps what the machine sent.
async function fakeLinkRelay(answer: (signedOwner: unknown) => Record<string, unknown>) {
  const seen: { path: string; body: Record<string, unknown> }[] = [];
  let environment = "";
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>;
    const path = request.url ?? "";
    seen.push({ path, body });
    const json = (value: unknown) => void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/v1/config") return json({ relayIssuer: RELAY, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop" });
    if (path === "/v1/link/challenge") return json({ challenge: "challenge", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (path === "/v1/unlink") return json({ ok: true });
    if (path === "/v1/link") {
      const claims = JSON.parse(Buffer.from(String(body.proof).split(".")[1] ?? "", "base64url").toString()) as { owner?: unknown };
      return json({ environmentId: environment, httpBaseUrl: "https://rbx-1.example.com", tunnelId: "t1", connectorToken: "not-a-real-connector-token", relayIssuer: RELAY, relayPublicKey: relayKeys.publicKey, ...answer(claims.owner) });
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

test("the machine signs the organization it means to join, and undoes a link the relay made for anyone else", async () => {
  const server = await startTestServer();
  const honest = await fakeLinkRelay((signedOwner) => ({ cloudUserId: ORG.id, owner: signedOwner, linkedBy: "user_admin" }));
  const older = await fakeLinkRelay(() => ({ cloudUserId: "user_admin" }));
  try {
    const { environmentId } = (await (await fetch(`${server.baseUrl}/.well-known/runnerbox/environment`)).json()) as { environmentId: string };
    honest.answerFor(environmentId);
    older.answerFor(environmentId);
    const link = async (relayUrl: string) => reason(await Effect.runPromise(Effect.exit(server.cloudLink.link({ relayUrl, accessToken: "token", tunnelPort: server.tunnelPort, owner: ORG, policy: { membersOnly: true, githubAccounts: ["owner"] } }))));

    // A relay older than owners links the person instead: the machine unlinks it and keeps nothing.
    assert.match(await link(older.url), /another owner than the one asked for/);
    assert.deepEqual(older.seen.map((request) => request.path), ["/v1/config", "/v1/link/challenge", "/v1/link", "/v1/unlink"]);
    assert.deepEqual(older.seen[1]?.body, { owner: ORG });
    assert.equal(await Effect.runPromise(server.cloudLink.state), null);

    assert.equal(await link(honest.url), "ok");
    const state = await Effect.runPromise(server.cloudLink.state);
    assert.deepEqual([state?.cloudUserId, state?.owner, state?.linkedBy], [ORG.id, ORG, "user_admin"]);
    assert.deepEqual(await Effect.runPromise(server.cloudLink.policy), { relayUrl: honest.url, owner: ORG, membersOnly: true, githubAccounts: ["owner"] });
  } finally {
    await Promise.all([server.close(), honest.close(), older.close()]);
  }
});
