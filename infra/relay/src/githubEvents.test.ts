import assert from "node:assert/strict";
import { test } from "node:test";
import { generateSigningKeyPair, type KeyPairPem, signJwt, verifyJwt } from "@runnerbox/connect/jwt";
import { CONNECT_TYP, environmentAudience, GitHubEventPayload, type GitHubSubscriptionTopic, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { MAX_INSTALLATIONS, PULL_REQUEST_EVENTS_PER_MINUTE, SUBSCRIBES_PER_MINUTE } from "./githubEvents.ts";
import type { DeliveryCounts } from "./githubForward.ts";
import { MAX_LINKS_PER_OWNER } from "./linkCaps.ts";
import { createRelay } from "./relay.ts";
import { createStore } from "./store.ts";
import { fakeGitHub, type FakeWorld } from "./testing/fakeGitHub.ts";
import { fakeIdentity, fakeTunnels } from "./testing/fakes.ts";
import { sqliteD1 } from "./testing/sqliteD1.ts";

// The App's events through the relay, against a stand-in GitHub and stand-in tunnels: who may
// subscribe, and that each event reaches only the environments that proved access to it.

const ISSUER = "https://relay.example.com";
const SECRET = "webhook-secret";
const ALICE_TOKEN = "ghu_alice_token";
const BOB_TOKEN = "ghu_bob_token";

const world = (): FakeWorld => ({
  installations: [
    { id: 100, account: { login: "example-org", id: 10, type: "Organization" }, permissions: { organization_self_hosted_runners: "write", pull_requests: "write" } },
    { id: 200, account: { login: "other-org", id: 20, type: "Organization" }, permissions: { organization_self_hosted_runners: "write" } },
    { id: 300, account: { login: "pending-org", id: 30, type: "Organization" }, permissions: { pull_requests: "write" } },
    { id: 400, account: { login: "example-user", id: 1, type: "User" }, permissions: {} },
  ],
  repositories: { "example-org/app": { id: 501, private: true }, "example-org/site": { id: 502, private: false }, "other-org/tool": { id: 601, private: true } },
  renamed: { "example-org/old-app": 501 },
  users: {
    [ALICE_TOKEN]: { id: 1, installations: [100, 200, 300, 400], admin: ["example-org", "pending-org"], push: ["example-org/app"], read: [] },
    [BOB_TOKEN]: { id: 2, installations: [100, 400], admin: [], push: [], read: ["example-org/app"] },
  },
});

async function setup(options: { webhookSecret?: string | undefined; world?: FakeWorld } = { webhookSecret: SECRET }) {
  let clock = Date.parse("2026-06-01T12:00:00Z");
  const now = () => clock;
  const keys = await generateSigningKeyPair();
  const db = sqliteD1();
  const store = createStore(db, now);
  const github = fakeGitHub(options.world ?? world());
  const tasks: Promise<DeliveryCounts>[] = [];
  const relay = createRelay({
    config: { issuer: ISSUER, signingPrivateKey: keys.privateKey, signingPublicKey: keys.publicKey, clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", tunnelBaseDomain: "example.com", requireHttps: false, cleanupMode: "off" },
    github: { slug: "example-app", webhookSecret: options.webhookSecret, app: undefined },
    background: (task) => void tasks.push(task),
    store,
    identity: fakeIdentity({}),
    tunnels: fakeTunnels(() => "http://127.0.0.1:9").provider,
    now,
    fetch: github.fetch,
  });
  const answers: string[] = [];
  const call = async (path: string, init: RequestInit) => {
    const response = await relay.fetch(new Request(`${ISSUER}${path}`, { method: "POST", ...init }));
    const text = await response.text();
    answers.push(text);
    return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
  };

  // A linked environment with a ready tunnel at its own address.
  const link = async (userId: string, environmentId: string) => {
    const environment = await generateSigningKeyPair();
    const key = { ownerId: userId, environmentId };
    const httpBaseUrl = `https://${environmentId}.example.com`;
    await store.claimLink({ owner_id: userId, owner_kind: "user", linked_by: userId, environment_id: environmentId, label: environmentId, environment_public_key: environment.publicKey, http_base_url: httpBaseUrl }, MAX_LINKS_PER_OWNER);
    const allocation = await store.beginAllocation(key, { hostname: `${environmentId}.example.com`, httpBaseUrl, originHost: "127.0.0.1", originPort: 4518 });
    await store.checkpoint(key, allocation!.generation, { tunnelId: `tunnel-${environmentId}`, dnsRecordId: `dns-${environmentId}`, ready: true });
    return { userId, environmentId, keys: environment };
  };

  const subscribe = async (environment: { userId: string; environmentId: string; keys: KeyPairPem }, topic: GitHubSubscriptionTopic, githubToken: string, options: { lifetime?: number; privateKey?: string } = {}) => {
    const iat = Math.floor(clock / 1000);
    const proof = await signJwt({
      privateKey: options.privateKey ?? environment.keys.privateKey,
      typ: RELAY_GITHUB_TYP.subscribe,
      payload: { iss: environmentAudience(environment.environmentId), aud: ISSUER, sub: environment.environmentId, jti: crypto.randomUUID(), iat, exp: iat + (options.lifetime ?? 60), cloudUserId: environment.userId, environmentId: environment.environmentId, topic },
    });
    return { proof, ...(await call("/v1/github/subscriptions", { body: JSON.stringify({ proof, githubToken }), headers: { "content-type": "application/json" } })) };
  };

  const webhook = async (event: string, payload: unknown, options: { deliveryId?: string; secret?: string } = {}) => {
    const body = JSON.stringify(payload);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(options.secret ?? SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return call("/v1/github/events", { body, headers: { "x-github-event": event, "x-github-delivery": options.deliveryId ?? crypto.randomUUID(), "x-hub-signature-256": `sha256=${signature}` } });
  };

  // Waits for forwarding, then returns what each environment was sent, checked as the environment would.
  const delivered = async () => {
    await Promise.all(tasks.splice(0));
    const sent = github.deliveries.splice(0);
    return Promise.all(
      sent.map(async (delivery) => {
        const environmentId = new URL(delivery.url).hostname.split(".")[0]!;
        assert.equal(new URL(delivery.url).pathname, "/api/github/events");
        const { event } = JSON.parse(delivery.body) as { event: string };
        const claims = Schema.decodeUnknownSync(GitHubEventPayload)(await verifyJwt({ publicKey: keys.publicKey, token: event, typ: RELAY_GITHUB_TYP.event, issuer: ISSUER, audience: environmentAudience(environmentId), now: clock }));
        return { environmentId, claims };
      }),
    );
  };

  return { relay, db, store, github, call, link, subscribe, webhook, delivered, answers, seconds: () => Math.floor(clock / 1000), advance: (seconds: number) => void (clock += seconds * 1000) };
}

const jobEvent = (installationId: number, deliveryAction = "queued") => ({
  action: deliveryAction,
  installation: { id: installationId, node_id: "x" },
  repository: { id: 501, full_name: "example-org/app", private: true, owner: { login: "example-org" }, description: "kept out" },
  workflow_job: { id: 9001, run_id: 7001, name: "build kept out", head_branch: "kept-out", labels: ["self-hosted", "example"], runner_name: null, created_at: "2026-06-01T11:59:00Z", started_at: null, completed_at: null, steps: [] },
  sender: { login: "kept-out" },
});

const pullEvent = (repository: { id: number; full_name: string }, action = "opened") => ({
  action,
  number: 7,
  installation: { id: 100 },
  repository: { ...repository, private: true, owner: { login: "example-org" } },
  pull_request: { title: "kept out", body: "kept out", draft: false, user: { login: "example-author" }, head: { sha: "abc123", ref: "feature", repo: { id: 999 } }, base: { ref: "main", repo: { id: repository.id } } },
});

test("a delivery is refused without GitHub's signature or past the size cap, dropped when replayed, and ignored unless it's an event the relay forwards", async () => {
  const { webhook, call, link, subscribe, delivered } = await setup();
  const alice = await link("user_alice", "env-a");
  assert.equal((await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN)).status, 200);

  assert.deepEqual((await webhook("workflow_job", jobEvent(100), { secret: "another-secret" })).status, 401);
  assert.equal((await call("/v1/github/events", { body: JSON.stringify(jobEvent(100)), headers: { "x-github-event": "workflow_job", "x-github-delivery": "d0" } })).status, 401);
  assert.equal((await call("/v1/github/events", { body: "x".repeat(1_048_577), headers: { "x-github-event": "workflow_job" } })).status, 413);
  assert.deepEqual(await delivered(), []);

  assert.deepEqual((await webhook("workflow_job", jobEvent(100), { deliveryId: "d1" })).body, { outcome: "accepted", environments: 1 });
  assert.deepEqual((await webhook("workflow_job", jobEvent(100), { deliveryId: "d1" })).body, { outcome: "duplicate" });
  assert.equal((await delivered()).length, 1);

  assert.deepEqual((await webhook("push", { ref: "main" })).body, { outcome: "ignored" });
  assert.deepEqual((await webhook("workflow_job", jobEvent(100, "waiting"))).body, { outcome: "ignored" });
  assert.deepEqual((await webhook("pull_request", pullEvent({ id: 501, full_name: "example-org/app" }, "labeled"))).body, { outcome: "ignored" });
  assert.deepEqual(await delivered(), []);
});

test("an event reaches only the environments subscribed to its installation or repository, cut to the fields it needs", async () => {
  const { webhook, link, subscribe, delivered } = await setup();
  const alice = await link("user_alice", "env-a");
  const bob = await link("user_bob", "env-b");
  assert.deepEqual((await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN)).body, { _tag: "runners", installationId: 100, account: "example-org", accountType: "Organization", expiresAt: "2026-06-02T12:00:00.000Z" });
  assert.deepEqual((await subscribe(bob, { _tag: "pullRequests", repositories: ["example-org/site"] }, BOB_TOKEN)).body, {
    _tag: "pullRequests",
    subscribed: [],
    refused: [{ repository: "example-org/site", reason: "no_push_access" }],
  });
  assert.equal((await subscribe(alice, { _tag: "pullRequests", repositories: ["example-org/app"] }, ALICE_TOKEN)).status, 200);

  await webhook("workflow_job", jobEvent(100), { deliveryId: "job-1" });
  const [job, ...noMoreJobs] = await delivered();
  assert.deepEqual(noMoreJobs, []);
  assert.equal(job?.environmentId, "env-a");
  assert.deepEqual([job?.claims.jti, job?.claims.sub, job!.claims.exp - job!.claims.iat], ["job-1", "user_alice", 60]);
  assert.deepEqual(job?.claims.event, {
    _tag: "workflowJob",
    installationId: 100,
    account: "example-org",
    repository: "example-org/app",
    private: true,
    action: "queued",
    job: { id: 9001, runId: 7001, labels: ["self-hosted", "example"], runnerName: null, createdAt: "2026-06-01T11:59:00Z", startedAt: null, completedAt: null },
  });

  await webhook("workflow_job", jobEvent(200));
  assert.deepEqual(await delivered(), [], "no one subscribed to installation 200");

  await webhook("pull_request", pullEvent({ id: 501, full_name: "example-org/app" }, "synchronize"));
  await webhook("pull_request", pullEvent({ id: 502, full_name: "example-org/site" }));
  const pulls = await delivered();
  assert.deepEqual(
    pulls.map((each) => [each.environmentId, each.claims.event]),
    [
      [
        "env-a",
        { _tag: "pullRequest", installationId: 100, repository: "example-org/app", private: true, action: "synchronize", number: 7, headSha: "abc123", baseRef: "main", draft: false, author: "example-author", headIsFork: true },
      ],
    ],
  );
});

test("a subscription is refused to a user who isn't the installation's admin, for an org that hasn't granted runners, and for a repository without push access", async () => {
  const { link, subscribe } = await setup();
  const alice = await link("user_alice", "env-a");
  const bob = await link("user_bob", "env-b");
  const refusal = async (...args: Parameters<typeof subscribe>) => {
    const { status, body } = await subscribe(...args);
    return [status, body.error];
  };
  assert.deepEqual(await refusal(bob, { _tag: "runners", installationId: 100 }, BOB_TOKEN), [403, "not_admin"]);
  assert.deepEqual(await refusal(bob, { _tag: "runners", installationId: 400 }, BOB_TOKEN), [403, "not_admin"], "another user's personal account");
  assert.deepEqual(await refusal(alice, { _tag: "runners", installationId: 300 }, ALICE_TOKEN), [403, "app_missing_permission"]);
  assert.deepEqual(await refusal(alice, { _tag: "runners", installationId: 999 }, ALICE_TOKEN), [404, "installation_not_found"]);
  assert.deepEqual(await refusal(alice, { _tag: "runners", installationId: 100 }, "ghu_revoked"), [401, "github_token_invalid"]);
  assert.deepEqual((await subscribe(alice, { _tag: "runners", installationId: 400 }, ALICE_TOKEN)).body.accountType, "User");

  // Bob can read the private repository but not push to it; a public one he can see is no different.
  assert.deepEqual((await subscribe(bob, { _tag: "pullRequests", repositories: ["example-org/app", "example-org/site", "other-org/tool"] }, BOB_TOKEN)).body, {
    _tag: "pullRequests",
    subscribed: [],
    refused: [
      { repository: "example-org/app", reason: "no_push_access" },
      { repository: "example-org/site", reason: "no_push_access" },
      { repository: "other-org/tool", reason: "repository_not_found" },
    ],
  });
  // GitHub redirects a renamed repository's old name; the redirect isn't followed.
  assert.deepEqual((await subscribe(alice, { _tag: "pullRequests", repositories: ["example-org/old-app"] }, ALICE_TOKEN)).body.refused, [{ repository: "example-org/old-app", reason: "repository_not_found" }]);
});

test("a subscription proof is checked against the linked key, used once and short-lived, and an unlinked environment is refused", async () => {
  const { link, subscribe, call } = await setup();
  const alice = await link("user_alice", "env-a");
  const stranger = await generateSigningKeyPair();
  const topic = { _tag: "runners", installationId: 100 } as const;
  const error = async (...args: Parameters<typeof subscribe>) => (await subscribe(...args)).body.error;
  assert.equal(await error(alice, topic, ALICE_TOKEN, { privateKey: stranger.privateKey }), "subscribe_proof_invalid");
  assert.equal(await error(alice, topic, ALICE_TOKEN, { lifetime: 300 }), "subscribe_proof_invalid");
  assert.equal(await error({ ...alice, environmentId: "env-unlinked" }, topic, ALICE_TOKEN), "subscribe_proof_invalid", "the same as a bad signature");
  const { proof } = await subscribe(alice, topic, ALICE_TOKEN);
  assert.equal((await call("/v1/github/subscriptions", { body: JSON.stringify({ proof, githubToken: ALICE_TOKEN }) })).body.error, "replayed");
});

test("subscriptions last a day unless renewed, and unlinking removes them", async () => {
  const { link, subscribe, webhook, delivered, advance, call, db, seconds } = await setup();
  const alice = await link("user_alice", "env-a");
  await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN);
  advance(23 * 3600);
  await webhook("workflow_job", jobEvent(100));
  assert.equal((await delivered()).length, 1);
  await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN);
  advance(2 * 3600);
  await webhook("workflow_job", jobEvent(100));
  assert.equal((await delivered()).length, 1, "renewed");
  advance(23 * 3600);
  await webhook("workflow_job", jobEvent(100));
  assert.deepEqual(await delivered(), [], "expired");

  await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN);
  const iat = seconds();
  const unlink = await signJwt({ privateKey: alice.keys.privateKey, typ: CONNECT_TYP.unlinkProof, payload: { iss: environmentAudience("env-a"), aud: ISSUER, sub: "env-a", jti: crypto.randomUUID(), iat, exp: iat + 60, environmentId: "env-a" } });
  assert.equal((await call("/v1/unlink", { body: JSON.stringify({ proof: unlink }) })).status, 200);
  assert.equal(await db.prepare("SELECT 1 FROM github_subscriptions").first(), null);
  await webhook("workflow_job", jobEvent(100));
  assert.deepEqual(await delivered(), []);
});

test("subscribing is rate limited, and an environment holds a bounded number of installations", async () => {
  const many: FakeWorld = world();
  for (let index = 1; index <= MAX_INSTALLATIONS + 1; index++) {
    many.installations.push({ id: 1000 + index, account: { login: `org-${index}`, id: 1000 + index, type: "Organization" }, permissions: { organization_self_hosted_runners: "write" } });
    many.users[ALICE_TOKEN]!.installations.push(1000 + index);
    many.users[ALICE_TOKEN]!.admin.push(`org-${index}`);
  }
  const { link, subscribe, advance } = await setup({ webhookSecret: SECRET, world: many });
  const alice = await link("user_alice", "env-a");
  for (let index = 1; index <= SUBSCRIBES_PER_MINUTE; index++) assert.equal((await subscribe(alice, { _tag: "runners", installationId: 1000 + index }, ALICE_TOKEN)).status, 200);
  assert.deepEqual((await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN)).body.error, "rate_limited");
  advance(60);
  assert.deepEqual((await subscribe(alice, { _tag: "runners", installationId: 1000 + MAX_INSTALLATIONS + 1 }, ALICE_TOKEN)).body.error, "too_many_installations");
  assert.equal((await subscribe(alice, { _tag: "runners", installationId: 1001 }, ALICE_TOKEN)).status, 200, "renewing one already held");
});

test("events nobody subscribed to use up no one's limit, and a big job matrix isn't limited", async () => {
  const { link, subscribe, webhook, delivered } = await setup();
  const alice = await link("user_alice", "env-a");
  await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN);
  // Anyone can open pull requests from a fork on a public repository the App is on.
  for (let index = 0; index < PULL_REQUEST_EVENTS_PER_MINUTE + 30; index++) assert.deepEqual((await webhook("pull_request", pullEvent({ id: 502, full_name: "example-org/site" }))).body, { outcome: "accepted", environments: 0 });
  // A 50-job matrix sends 150 events.
  for (let index = 0; index < 150; index++) assert.deepEqual((await webhook("workflow_job", jobEvent(100))).body, { outcome: "accepted", environments: 1 });
  assert.equal((await delivered()).length, 150);
});

test("a repository's pull request events are limited on their own counter", async () => {
  const { link, subscribe, webhook, delivered, advance } = await setup();
  const alice = await link("user_alice", "env-a");
  await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN);
  await subscribe(alice, { _tag: "pullRequests", repositories: ["example-org/app"] }, ALICE_TOKEN);
  for (let index = 0; index < PULL_REQUEST_EVENTS_PER_MINUTE; index++) await webhook("pull_request", pullEvent({ id: 501, full_name: "example-org/app" }));
  assert.deepEqual((await webhook("pull_request", pullEvent({ id: 501, full_name: "example-org/app" }))).body, { outcome: "limited" });
  assert.deepEqual((await webhook("workflow_job", jobEvent(100))).body, { outcome: "accepted", environments: 1 }, "the installation's runner events go on");
  assert.equal((await delivered()).length, PULL_REQUEST_EVENTS_PER_MINUTE + 1);
  advance(60);
  assert.deepEqual((await webhook("pull_request", pullEvent({ id: 501, full_name: "example-org/app" }))).body, { outcome: "accepted", environments: 1 });
});

test("the GitHub token goes only to api.github.com and appears in no answer or delivery", async () => {
  const { link, subscribe, webhook, delivered, answers, github } = await setup();
  const alice = await link("user_alice", "env-a");
  const bob = await link("user_bob", "env-b");
  await subscribe(alice, { _tag: "runners", installationId: 100 }, ALICE_TOKEN);
  await subscribe(alice, { _tag: "pullRequests", repositories: ["example-org/app", "other-org/tool"] }, ALICE_TOKEN);
  await subscribe(bob, { _tag: "runners", installationId: 100 }, BOB_TOKEN);
  await webhook("workflow_job", jobEvent(100));
  await webhook("pull_request", pullEvent({ id: 501, full_name: "example-org/app" }));
  const sent = [...github.deliveries];
  assert.equal((await delivered()).length, 2);
  for (const text of [...answers, ...sent.map((each) => `${each.body} ${each.authorization}`)]) {
    assert.ok(!text.includes(ALICE_TOKEN) && !text.includes(BOB_TOKEN) && !text.includes("kept out"), text);
  }
  assert.ok(github.calls.length > 0 && github.calls.every((each) => each.url.startsWith("https://api.github.com/")));
});

test("a relay without the App's webhook secret answers 404, and says so in its config", async () => {
  const { call, relay } = await setup({ webhookSecret: undefined });
  assert.deepEqual([(await call("/v1/github/events", { body: "{}" })).status, (await call("/v1/github/subscriptions", { body: "{}" })).status], [404, 404]);
  const config = (await (await relay.fetch(new Request(`${ISSUER}/v1/config`))).json()) as { githubApp?: unknown };
  assert.deepEqual(config.githubApp, { slug: "example-app", events: false, pass: false });
});
