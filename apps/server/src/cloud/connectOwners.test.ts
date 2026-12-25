import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { issueTicket, openSession, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import { generateSigningKeyPair, type KeyPairPem, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { ALL_SCOPES, CONNECT_TYP, type ConnectPolicy, DEFAULT_REVIEW_RULES, environmentAudience, UserId } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startTestServer } from "../testing/testServer.ts";

// The machine's side of organizations, against a stand-in relay that signs with a key of its own
// as the real one would, from the wire contracts. The relay in this repository doesn't link
// organizations yet; `infra/relay/src/connect.test.ts` runs a person's link against its real code.
// Making and removing links is in `linking.test.ts`.

const RELAY = "https://relay.example.com";
const ORG = { kind: "org", id: "org_example" } as const;
const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const LINKED_AT = "2026-12-01T00:00:00.000Z";
const linkFile = (relayPublicKey: string, owner: Record<string, unknown>) => ({
  relayUrl: RELAY,
  relayIssuer: RELAY,
  relayPublicKey,
  httpBaseUrl: "https://rbx-1.example.com",
  connectorToken: "not-a-real-connector-token",
  tunnelPort: 1,
  linkedAt: LINKED_AT,
  ...owner,
});
const OPEN: ConnectPolicy = { membersOnly: false, githubAccounts: [] };
const MEMBER_SCOPES = ["history:read", "runners:read"];
const ADMIN_SCOPES = ["history:read", "runners:read", "reviews:configure"];

// GitHub with the App installed for two accounts: `owner` on owner/name, `someone` on someone/else.
// A search finds one pull request on each repository it names, and `searched` keeps its query.
async function fakeGitHub() {
  const searched: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Bearer ${USER_TOKEN}`) return json(401, {});
    if (path.startsWith("/user/installations?")) return json(200, { installations: [{ id: 11, repository_selection: "selected", account: { login: "owner" } }, { id: 12, repository_selection: "selected", account: { login: "someone" } }] });
    if (path.startsWith("/user/installations/11/repositories?")) return json(200, { total_count: 1, repositories: [{ full_name: "owner/name" }] });
    if (path.startsWith("/user/installations/12/repositories?")) return json(200, { total_count: 1, repositories: [{ full_name: "someone/else" }] });
    if (path.includes("/pulls?")) return json(200, []);
    if (path.startsWith("/search/issues?")) {
      const query = new URL(path, "http://127.0.0.1").searchParams.get("q") ?? "";
      searched.push(query);
      const items = [...query.matchAll(/repo:(\S+)/g)].map((match) => ({ repository_url: `http://127.0.0.1/repos/${match[1]}` }));
      return json(200, { total_count: items.length, incomplete_results: false, items });
    }
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, searched, close: () => new Promise((resolve) => server.close(resolve)) };
}

type Client = Effect.Success<ReturnType<typeof openSession>>["client"];
type Held = { readonly key: ProofKey; readonly token: string };

// A server linked as `owner` describes, to a relay holding `keys`, with the owner's bounds `policy`
// (open by default) or, given null, none written, signing relay requests to it.
async function linkedServer(keys: KeyPairPem, owner: Record<string, unknown>, options: { apiBase?: string; policy?: ConnectPolicy | null } = {}) {
  const server = await startTestServer({
    queue: { apiBase: options.apiBase ?? "http://127.0.0.1:9", app: TEST_APP, reportEnvPath: "/nonexistent/report.env", timing: TIMING },
    prepare: async (stateDir) => {
      await writeGitHubSession(stateDir);
      await writeFile(join(stateDir, ".server", "connect.json"), JSON.stringify(linkFile(keys.publicKey, owner)), { mode: 0o600 });
      const policy = options.policy === undefined ? OPEN : options.policy;
      if (policy !== null) await writeFile(join(stateDir, ".server", "connect-policy.json"), JSON.stringify({ v: 1, linkedAt: LINKED_AT, ...policy }), { mode: 0o600 });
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
  // Redeems a minted credential with the client's key, as the relay's client would.
  const redeem = (key: ProofKey, credential: unknown) => Effect.runPromise(pairWithCode(server.tunnelBaseUrl, String(credential), "connect", prover(key)));
  // A Connect session as the relay brokers one: minted for `claims`, then redeemed.
  const connect = async (claims: Record<string, unknown>) => {
    const key = await createProofKey();
    const minted = await mint(key, claims);
    assert.equal(minted.status, 200, JSON.stringify(minted.body));
    const paired = await redeem(key, minted.body.credential);
    const answer = await verifyJwt({ publicKey: descriptor.publicKey, token: String(minted.body.proof), typ: CONNECT_TYP.mintResponse, issuer: environmentAudience(descriptor.environmentId), audience: RELAY, now: Date.now() });
    return { key, token: paired.token, scopes: paired.scopes, answer };
  };
  // Whether a Connect session still opens a socket through the tunnel.
  const ticket = (session: Held) => Effect.runPromise(issueTicket(server.tunnelBaseUrl, session.token, prover(session.key))).then(() => "ok", () => "refused");
  // Runs `use` over the session's socket, through the tunnel, and says how it ended.
  const over = async <A, E>(session: Held, use: (client: Client) => Effect.Effect<A, E>) =>
    reason(await Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.tunnelBaseUrl, session.token, prover(session.key)), ({ client }) => Effect.exit(use(client))))));
  const setPolicy = (policy: ConnectPolicy) => Effect.runPromise(server.cloudLink.setPolicy(policy));
  return { server, signed, post, mint, redeem, connect, ticket, over, setPolicy };
}

const prover = (key: ProofKey) => (request: { method: string; url: string }) => createProof(key, request);
const reason = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? "ok" : Cause.pretty(exit.cause));

let relayKeys: KeyPairPem;
let github: Awaited<ReturnType<typeof fakeGitHub>>;
let org: Awaited<ReturnType<typeof linkedServer>>;

before(async () => {
  relayKeys = await generateSigningKeyPair();
  github = await fakeGitHub();
  org = await linkedServer(relayKeys, { cloudUserId: ORG.id, owner: ORG, linkedBy: "user_admin" }, { apiBase: github.apiBase });
});

after(async () => {
  await org.server.close();
  await github.close();
});

test("the relay's role picks a row of the machine's own table, and the signed answer says what was granted", async () => {
  const member = await org.connect({ sub: "user_member", owner: ORG, role: "member" });
  assert.deepEqual(member.scopes, MEMBER_SCOPES);
  const admin = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
  assert.deepEqual(admin.scopes, ADMIN_SCOPES);
  assert.deepEqual([admin.answer.memberId, admin.answer.owner, admin.answer.role, admin.answer.scopes], ["user_admin", ORG, "admin", ADMIN_SCOPES]);
  // A relay that names no role asks for a member, as it always did.
  assert.deepEqual((await org.connect({ sub: "user_member", owner: ORG })).scopes, MEMBER_SCOPES);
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
  await org.setPolicy({ membersOnly: true, githubAccounts: [] });
  try {
    const capped = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
    assert.deepEqual([capped.scopes, capped.answer.role], [MEMBER_SCOPES, "member"]);
  } finally {
    await org.setPolicy(OPEN);
  }
});

test("through Connect, every review write that names a repository needs its account approved, and rules need every repository on to be", async () => {
  const admin = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
  const notApproved = /hasn't approved that repository's account/;
  // Each write that names `repo`, in an order that works from reviews off back to off.
  const writes = (repo: string): ReadonlyArray<(client: Client) => Effect.Effect<unknown, unknown>> => [
    (client) => client["reviews.setRepo"]({ repo, review: true }),
    (client) => client["reviews.setPost"]({ repo, post: true }),
    (client) => client["reviews.remember"]({ repo, text: "Generated files are fine." }),
    (client) => client["reviews.forget"]({ repo, id: "none" }),
    (client) => client["reviews.reword"]({ repo, id: "none", text: "Generated files are fine." }),
    (client) => client["reviews.setPost"]({ repo, post: false }),
    (client) => client["reviews.setRepo"]({ repo, review: false }),
  ];
  const outcomes = async (repo: string) => {
    const seen: string[] = [];
    for (const write of writes(repo)) seen.push(await org.over(admin, write));
    return seen;
  };
  const setRules = (client: Client) => client["reviews.setRules"]({ rules: DEFAULT_REVIEW_RULES });

  // None approved: every write is refused.
  for (const outcome of await outcomes("owner/name")) assert.match(outcome, notApproved);
  // Approving an account grants more, so the admin's session goes on.
  await org.setPolicy({ membersOnly: false, githubAccounts: ["Owner"] });
  try {
    assert.deepEqual(await outcomes("owner/name"), ["ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
    for (const outcome of await outcomes("someone/else")) assert.match(outcome, notApproved);
    assert.equal(await org.over(admin, setRules), "ok");

    // A device the owner paired with access:write isn't limited: it turns on someone/else.
    const { code } = await org.server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(org.server.baseUrl, code, "app"));
    const asOwner = async (use: (client: Client) => Effect.Effect<unknown, unknown>) => reason(await Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(org.server.baseUrl, token), ({ client }) => Effect.exit(use(client))))));
    assert.equal(await asOwner((client) => client["reviews.setRepo"]({ repo: "someone/else", review: true })), "ok");
    // Once it's on, a Connect admin can't turn it off, and can't change rules, which would reach it.
    assert.match(await org.over(admin, (client) => client["reviews.setRepo"]({ repo: "someone/else", review: false })), notApproved);
    assert.match(await org.over(admin, setRules), /Rules apply to every repository with reviews on/);
    assert.equal(await asOwner((client) => client["reviews.setRepo"]({ repo: "someone/else", review: false })), "ok");
    assert.equal(await org.over(admin, setRules), "ok");
  } finally {
    await org.setPolicy(OPEN);
  }
});

test("through Connect, recent pull requests are counted only on the accounts the owner approved", async () => {
  await org.setPolicy({ membersOnly: false, githubAccounts: ["owner"] });
  try {
    const admin = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
    let answer: unknown = null;
    const asked = await org.over(admin, (client) => client["reviews.recentPulls"]().pipe(Effect.tap((recent) => Effect.sync(() => void (answer = recent)))));
    assert.equal(asked, "ok");
    assert.deepEqual(answer, [{ repo: "owner/name", opened: 1 }]);
    assert.ok(github.searched.length > 0 && github.searched.every((query) => !query.includes("someone")));
  } finally {
    await org.setPolicy(OPEN);
  }
});

test("bounds that grant less end every admin session and unredeemed admin credential, and leave members", async () => {
  const member = await org.connect({ sub: "user_member", owner: ORG, role: "member" });
  try {
    // Removing an approved account.
    await org.setPolicy({ membersOnly: false, githubAccounts: ["owner"] });
    const admin = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
    const waiting = await createProofKey();
    const credential = (await org.mint(waiting, { sub: "user_admin", owner: ORG, role: "admin" })).body.credential;
    await org.setPolicy(OPEN);
    assert.deepEqual([await org.ticket(admin), await org.ticket(member)], ["refused", "ok"]);
    assert.equal(await org.redeem(waiting, credential).then(() => "ok", () => "refused"), "refused");

    // Turning members-only on.
    const another = await org.connect({ sub: "user_admin", owner: ORG, role: "admin" });
    await org.setPolicy({ membersOnly: true, githubAccounts: [] });
    assert.deepEqual([await org.ticket(another), await org.ticket(member)], ["refused", "ok"]);
  } finally {
    await org.setPolicy(OPEN);
  }
});

test("through the tunnel, a session minted for another owner than the current link's is refused", async () => {
  const session = await org.connect({ sub: "user_member", owner: ORG, role: "member" });
  const path = join(org.server.stateDir, ".server", "connect.json");
  const written = await readFile(path, "utf8");
  try {
    await writeFile(path, JSON.stringify({ ...JSON.parse(written), cloudUserId: "org_other", owner: { kind: "org", id: "org_other" } }));
    assert.equal(await org.ticket(session), "refused");
  } finally {
    await writeFile(path, written);
  }
  assert.equal(await org.ticket(session), "ok");
});

test("a revoke ends the member's sessions granted before the change and closes their socket, and nothing more", async () => {
  const leaving = await org.connect({ sub: "user_leaving", owner: ORG, role: "admin" });
  const staying = await org.connect({ sub: "user_staying", owner: ORG, role: "member" });
  const revokeProof = await org.signed(CONNECT_TYP.revoke, { sub: "user_leaving", owner: ORG, changedAt: Math.floor(Date.now() / 1000) });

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
  assert.deepEqual([await org.ticket(leaving), await org.ticket(staying)], ["refused", "ok"]);

  // The same proof again is refused, and a late one for an earlier change leaves a session minted since.
  assert.equal((await org.post("/api/connect/revoke", revokeProof)).status, 409);
  const back = await org.connect({ sub: "user_leaving", owner: ORG, role: "member" });
  const late = await org.signed(CONNECT_TYP.revoke, { sub: "user_leaving", owner: ORG, changedAt: Math.floor(Date.now() / 1000) - 60 });
  assert.deepEqual((await org.post("/api/connect/revoke", late)).body, { revoked: 0 });
  assert.equal(await org.ticket(back), "ok");

  // It names this link's owner, and a change no later than the proof itself.
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await org.post("/api/connect/revoke", await org.signed(CONNECT_TYP.revoke, { sub: "user_staying", owner: { kind: "org", id: "org_other" }, changedAt: now }))).status, 401);
  assert.equal((await org.post("/api/connect/revoke", await org.signed(CONNECT_TYP.revoke, { sub: "user_staying", owner: ORG, changedAt: now + 600 }))).status, 401);
  assert.equal(await org.ticket(staying), "ok");
});

test("a grant is dated by the relay's clock, so a revoke the relay dates after it ends it, however the machine's clock differs", async () => {
  // The relay's clock runs 90 seconds behind the machine's.
  const relayNow = Math.floor(Date.now() / 1000) - 90;
  const session = await org.connect({ sub: "user_behind", owner: ORG, role: "member", iat: relayNow, exp: relayNow + 120 });
  const revoke = await org.signed(CONNECT_TYP.revoke, { sub: "user_behind", owner: ORG, iat: relayNow + 30, exp: relayNow + 150, changedAt: relayNow + 30 });
  assert.deepEqual((await org.post("/api/connect/revoke", revoke)).body, { revoked: 1 });
  assert.equal(await org.ticket(session), "refused");
});

test("a link without bounds written grants members' scopes alone, and bounds that can't be read refuse every mint", async () => {
  const path = join(org.server.stateDir, ".server", "connect-policy.json");
  const written = await readFile(path, "utf8");
  try {
    await rm(path);
    assert.deepEqual((await org.connect({ sub: "user_admin", owner: ORG, role: "admin" })).scopes, MEMBER_SCOPES);
    assert.deepEqual(await Effect.runPromise(org.server.cloudLink.policy), { relayUrl: RELAY, owner: ORG, membersOnly: true, githubAccounts: [] });
    await writeFile(path, "{ not json");
    assert.equal((await org.mint(await createProofKey(), { sub: "user_member", owner: ORG, role: "member" })).status, 500);
  } finally {
    await writeFile(path, written);
  }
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
    assert.deepEqual((await org.connect({ sub: "user_admin", owner: ORG, role: "admin" })).scopes, ADMIN_SCOPES);
  } finally {
    await writeFile(path, written);
  }
});

test("a link from before owners is the person's own and nobody else's, and grants them members' scopes until they set bounds", async () => {
  const keys = await generateSigningKeyPair();
  // A person's ID reads as that person alone: never as an organization, whose members would reach it.
  const personal = await linkedServer(keys, { cloudUserId: "user_alice" }, { policy: null });
  try {
    assert.deepEqual((await personal.connect({ sub: "user_alice", role: "admin" })).scopes, MEMBER_SCOPES);
    await personal.setPolicy(OPEN);
    assert.deepEqual((await personal.connect({ sub: "user_alice", role: "admin" })).scopes, ADMIN_SCOPES);
    // A relay from before roles names none: reading, as before.
    assert.deepEqual((await personal.connect({ sub: "user_alice" })).scopes, MEMBER_SCOPES);
    const key = await createProofKey();
    assert.equal((await personal.mint(key, { sub: "user_bob", role: "member" })).status, 401);
    assert.equal((await personal.mint(key, { sub: "user_alice", owner: { kind: "org", id: "org_alice" }, role: "member" })).status, 401);
    // A revoke is for an organization's members; a person's link has none.
    assert.equal((await personal.post("/api/connect/revoke", await personal.signed(CONNECT_TYP.revoke, { sub: "user_alice", owner: { kind: "org", id: "org_alice" }, changedAt: Math.floor(Date.now() / 1000) }))).status, 401);
  } finally {
    await personal.server.close();
  }
});
