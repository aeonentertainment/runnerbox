import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningKeyPair, signJwt } from "@runnerbox/connect/jwt";
import { environmentAudience, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import { decodeJwt, exportPKCS8, generateKeyPair } from "jose";
import { PASSES_PER_REPOSITORY_PER_MINUTE, PASSES_PER_OWNER_PER_MINUTE } from "./githubPass.ts";
import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { type FakeWorld, fakeGitHub, PASS_TOKEN_PREFIX } from "./testing/fakeGitHub.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// Bot passes, against a stand-in GitHub that checks the App's JWT with the App's public key.

const ISSUER = "https://relay.example.com";
const CLIENT_ID = "Iv1.example";
const ALICE_TOKEN = "ghu_alice_token";
const BOB_TOKEN = "ghu_bob_token";
const REPOSITORIES = ["example-org/app", "example-org/site", "example-org/r1", "example-org/r2", "example-org/r3", "example-org/r4", "example-org/archive"];

async function setup(options: { granted?: string[]; withKey?: boolean } = {}) {
  let clock = Date.parse("2026-06-01T12:00:00Z");
  const now = () => clock;
  const appKeys = await generateKeyPair("RS256", { extractable: true });
  const world: FakeWorld = {
    installations: [],
    repositories: Object.fromEntries(REPOSITORIES.map((name, index) => [name, { id: 500 + index, private: name !== "example-org/site", archived: name === "example-org/archive" }])),
    renamed: { "example-org/old-app": 500 },
    users: {
      [ALICE_TOKEN]: { id: 1, installations: [], admin: [], push: REPOSITORIES, read: [] },
      [BOB_TOKEN]: { id: 2, installations: [], admin: [], push: [], read: ["example-org/app"] },
    },
    app: {
      clientId: CLIENT_ID,
      publicKey: appKeys.publicKey,
      // Installed everywhere but the public site.
      installedOn: Object.fromEntries(REPOSITORIES.filter((name) => name !== "example-org/site").map((name) => [name, 100])),
      granted: options.granted ?? ["pull_requests", "statuses", "contents"],
    },
  };
  const github = fakeGitHub(world, now);
  const keys = await generateSigningKeyPair();
  const store = createStore(sqliteD1(), now);
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.com", requireHttps: false, cleanupMode: "off" },
    github: { slug: "example-app", webhookSecret: undefined, app: options.withKey === false ? undefined : { clientId: CLIENT_ID, privateKey: await exportPKCS8(appKeys.privateKey) } },
    store,
    identity: fakeIdentity({}),
    tunnels: fakeTunnels(() => "http://127.0.0.1:9").provider,
    now,
    fetch: github.fetch,
  });
  // A linked environment of a person or an organization, and a way to ask for passes as it.
  const link = async (userId: string, environmentId: string) => {
    const environment = await generateSigningKeyPair();
    await store.claimLink({ owner_id: userId, owner_kind: userId.startsWith("org_") ? "org" : "user", linked_by: userId, environment_id: environmentId, label: environmentId, environment_public_key: environment.publicKey, http_base_url: `https://${environmentId}.example.com` }, MAX_LINKS_PER_OWNER);
    const proofFor = (repository: string, privateKey = environment.privateKey) => {
      const iat = Math.floor(clock / 1000);
      return signJwt({ privateKey, typ: RELAY_GITHUB_TYP.pass, payload: { iss: environmentAudience(environmentId), aud: ISSUER, sub: environmentId, jti: crypto.randomUUID(), iat, exp: iat + 60, cloudUserId: userId, environmentId, repository } });
    };
    return { proofFor, pass: async (repository: string, githubToken: string) => send(await proofFor(repository), githubToken) };
  };

  const answers: string[] = [];
  const send = async (proof: string, githubToken: string) => {
    const response = await relay.fetch(new Request(`${ISSUER}/v1/github/pass`, { method: "POST", body: JSON.stringify({ proof, githubToken }) }));
    const text = await response.text();
    answers.push(text);
    return { status: response.status, body: JSON.parse(text) as { error?: string; token?: string; expiresAt?: string; repository?: string } };
  };
  const alice = await link("user_alice", "env-a");
  const proofFor = alice.proofFor;
  const pass = (repository: string, githubToken = ALICE_TOKEN) => alice.pass(repository, githubToken);
  return { relay, github, link, pass, send, proofFor, answers, advance: (seconds: number) => void (clock += seconds * 1000), seconds: () => Math.floor(clock / 1000) };
}

test("a pass is an installation token for that one repository with pull requests and statuses write, signed for as the App", async () => {
  const { pass, github, seconds, send, proofFor, answers } = await setup();
  const answer = await pass("example-org/app");
  assert.deepEqual(answer, { status: 200, body: { repository: "example-org/app", token: `${PASS_TOKEN_PREFIX}100`, expiresAt: "2026-06-01T13:00:00.000Z" } });

  const minted = github.calls.find((call) => call.url.endsWith("/access_tokens"));
  assert.equal(minted?.url, "https://api.github.com/app/installations/100/access_tokens");
  assert.deepEqual(JSON.parse(minted?.body ?? "{}"), { repository_ids: [500], permissions: { pull_requests: "write", statuses: "write" } });
  const appJwt = decodeJwt(minted?.authorization?.replace(/^Bearer /, "") ?? "");
  assert.deepEqual([appJwt.iss, appJwt.iat, appJwt.exp], [CLIENT_ID, seconds() - 60, seconds() + 540]);
  // The user's token went only to the repository check; the App's JWT only to the App's routes.
  assert.deepEqual(
    github.calls.map((call) => [new URL(call.url).pathname, call.authorization === `Bearer ${ALICE_TOKEN}` ? "user" : "app"]),
    [["/repos/example-org/app", "user"], ["/repos/example-org/app/installation", "app"], ["/app/installations/100/access_tokens", "app"]],
  );

  const proof = await proofFor("example-org/app");
  assert.equal((await send(proof, ALICE_TOKEN)).status, 200);
  assert.deepEqual((await send(proof, ALICE_TOKEN)).body, { error: "replayed" });
  assert.deepEqual((await send(await proofFor("example-org/app", (await generateSigningKeyPair()).privateKey), ALICE_TOKEN)).body, { error: "pass_proof_invalid" });
  // An environment that was never linked is told the same as a bad signature.
  const stray = await generateSigningKeyPair();
  const iat = seconds();
  const strayProof = await signJwt({ privateKey: stray.privateKey, typ: RELAY_GITHUB_TYP.pass, payload: { iss: environmentAudience("env-gone"), aud: ISSUER, sub: "env-gone", jti: crypto.randomUUID(), iat, exp: iat + 60, cloudUserId: "user_alice", environmentId: "env-gone", repository: "example-org/app" } });
  assert.deepEqual(await send(strayProof, ALICE_TOKEN), { status: 400, body: { error: "pass_proof_invalid" } });
  assert.ok(answers.every((text) => !text.includes(ALICE_TOKEN)));
});

test("a pass is refused without push access, even on a public repository anyone can read, and where the App isn't installed or lacks a permission", async () => {
  const { pass, github, answers } = await setup();
  assert.deepEqual(await pass("example-org/app", BOB_TOKEN), { status: 403, body: { error: "no_push_access" } });
  assert.deepEqual(await pass("example-org/site", BOB_TOKEN), { status: 403, body: { error: "no_push_access" } }, "a public repository");
  assert.deepEqual(await pass("other-org/tool", ALICE_TOKEN), { status: 404, body: { error: "repository_not_found" } });
  assert.deepEqual(await pass("example-org/site", ALICE_TOKEN), { status: 404, body: { error: "not_installed" } });
  assert.deepEqual(await pass("example-org/app", "ghu_revoked"), { status: 401, body: { error: "github_token_invalid" } });
  // GitHub redirects a renamed repository's old name; the redirect isn't followed.
  assert.deepEqual(await pass("example-org/old-app", ALICE_TOKEN), { status: 404, body: { error: "repository_not_found" } });
  assert.deepEqual(await pass("example-org/archive", ALICE_TOKEN), { status: 403, body: { error: "repository_archived" } });
  assert.equal(github.calls.filter((call) => call.url.endsWith("/access_tokens")).length, 0, "no token was asked for");
  assert.ok(answers.every((text) => !text.includes("ghu_") && !text.includes(PASS_TOKEN_PREFIX)));

  const withoutStatuses = await setup({ granted: ["pull_requests"] });
  assert.deepEqual(await withoutStatuses.pass("example-org/app"), { status: 403, body: { error: "app_missing_permission" } });
});

test("passes are rate limited per repository and per owner", async () => {
  const { pass, advance } = await setup();
  for (let index = 0; index < PASSES_PER_REPOSITORY_PER_MINUTE; index++) assert.equal((await pass("example-org/r1")).status, 200);
  assert.deepEqual((await pass("example-org/r1")).body, { error: "rate_limited" });
  assert.equal((await pass("example-org/r2")).status, 200, "another repository");
  // The owner has asked 12 times this minute, refusals included.
  for (let index = 12; index < PASSES_PER_OWNER_PER_MINUTE; index++) assert.equal((await pass(index % 2 ? "example-org/r3" : "example-org/r4")).status, 200);
  assert.deepEqual((await pass("example-org/app")).body, { error: "rate_limited" }, "the owner's limit");
  advance(60);
  assert.equal((await pass("example-org/r1")).status, 200);
});

test("an organization's machines ask as the organization, and share its limit", async () => {
  const { link, pass } = await setup();
  const machines = [await link("org_example", "env-o1"), await link("org_example", "env-o2")];
  const repositories = ["example-org/app", "example-org/r1", "example-org/r2", "example-org/r3", "example-org/r4"];
  for (let index = 0; index < PASSES_PER_OWNER_PER_MINUTE; index++) assert.equal((await machines[index % 2]!.pass(repositories[index % 5]!, ALICE_TOKEN)).status, 200);
  assert.deepEqual((await machines[0]!.pass("example-org/r1", ALICE_TOKEN)).body, { error: "rate_limited" });
  assert.equal((await pass("example-org/r1")).status, 200, "a member's own machine has its own limit");
});

test("requests that fail the push check never use up a repository's passes for someone who can push", async () => {
  const { pass, link } = await setup();
  const mallory = await link("user_mallory", "env-m");
  for (let index = 0; index < PASSES_PER_REPOSITORY_PER_MINUTE * 2; index++) assert.equal((await mallory.pass("example-org/app", `ghu_junk_${index}`)).status, 401);
  for (let index = 0; index < 3; index++) assert.equal((await mallory.pass("example-org/app", BOB_TOKEN)).status, 403);
  assert.equal((await pass("example-org/app")).status, 200);
});

test("a relay without the App's key answers 404, and says whether it hands out passes", async () => {
  const without = await setup({ withKey: false });
  assert.deepEqual(await without.pass("example-org/app"), { status: 404, body: { error: "github_not_configured" } });
  assert.equal(without.github.calls.length, 0);
  const config = async (relay: typeof without.relay) => ((await (await relay.fetch(new Request(`${ISSUER}/v1/config`))).json()) as { githubApp?: unknown }).githubApp;
  assert.deepEqual(await config(without.relay), { slug: "example-app", events: false, pass: false });
  assert.deepEqual(await config((await setup()).relay), { slug: "example-app", events: false, pass: true });
});
