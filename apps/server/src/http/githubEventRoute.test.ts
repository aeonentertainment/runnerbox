import assert from "node:assert/strict";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { generateSigningKeyPair } from "@runnerbox/connect/jwt";
import { environmentAudience, type GitHubEvent, RELAY_GITHUB_TYP } from "@runnerbox/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { serveDemand } from "runnerbox/src/registrar/serve-demand.ts";
import { TEST_APP, writeGitHubSession } from "../testing/githubSession.ts";
import { startStandInRelay } from "../testing/standInRelay.ts";
import { startTestServer } from "../testing/testServer.ts";

// A real server linked to a stand-in relay, which signs and posts events as the relay does. The
// server is signed in, reviews owner/name, has a runner pool in owner's org, and let the relay check
// its GitHub access, so it's subscribed to owner/name's pull request events and the runner events of
// owner's installation, 1. Only a current event from the linked relay, for this environment and its
// user, gets through, once, and only one it subscribed to is published.

let relay: Awaited<ReturnType<typeof startStandInRelay>>;
let server: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  relay = await startStandInRelay();
  relay.script.installations = [{ id: 1, account: "owner" }];
  server = await startTestServer({
    fixtures: false,
    // The stand-in also answers as GitHub, listing owner's installation.
    queue: { apiBase: relay.url, reportEnvPath: "/nonexistent/report.env", app: TEST_APP, timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } },
    prepare: async (stateDir) => {
      await relay.linkTo(stateDir, { relayChecksGitHubAccess: true });
      await writeGitHubSession(stateDir);
      await writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/name"] }));
    },
  });
  await serveDemand(server.stateDir, [{ name: "linux", want: { label: "example-linux", org: "owner" } }])();
  await server.checkGitHubSubscriptions();
  assert.deepEqual(relay.subscribed.map((each) => each.repositories), [["owner/name"]]);
  assert.deepEqual(relay.runnersAsked.map((each) => each.installationId), [1]);
});
after(async () => {
  await server.close();
  await relay.close();
});

const PULL: GitHubEvent = { _tag: "pullRequest", installationId: 1, repository: "owner/name", private: true, action: "synchronize", number: 7, headSha: "a".repeat(40), baseRef: "main", draft: false, author: "octocat", headIsFork: false };
const answer = async (response: Response) => [response.status, await response.json()];
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

// Listens for events until the function it returns is called, which gives what it heard.
const listen = async () => {
  const done = Effect.runSync(Deferred.make<void>());
  const fiber = Effect.runFork(server.githubEvents.events.pipe(Stream.interruptWhen(Deferred.await(done)), Stream.runCollect));
  await settle();
  return async () => {
    await settle();
    Effect.runSync(Deferred.succeed(done, undefined));
    return Effect.runPromise(Fiber.join(fiber));
  };
};

test("an event the linked relay forwards is published to whoever listens", async () => {
  const heard = await listen();
  assert.deepEqual(await answer(await relay.deliver(server.tunnelBaseUrl, await relay.sign(PULL))), [202, { ok: true }]);
  assert.deepEqual(await heard(), [PULL]);
});

test("an event is refused unless it's current, from the linked relay, for this environment and its user, and new", async () => {
  const forger = await generateSigningKeyPair();
  const now = Math.floor(Date.now() / 1000);
  const heard = await listen();
  const refused = async (token: Promise<string>) => answer(await relay.deliver(server.tunnelBaseUrl, await token));
  const rejected = [401, { error: "proof_rejected" }];
  assert.deepEqual(await refused(relay.sign(PULL, {}, { privateKey: forger.privateKey })), rejected, "signed by another key");
  assert.deepEqual(await refused(relay.sign(PULL, {}, { typ: RELAY_GITHUB_TYP.subscribe })), rejected, "made for another step");
  assert.deepEqual(await refused(relay.sign(PULL, { aud: environmentAudience("another-environment") })), rejected, "for another environment");
  assert.deepEqual(await refused(relay.sign(PULL, { environmentId: "another-environment" })), rejected, "naming another environment");
  assert.deepEqual(await refused(relay.sign(PULL, { sub: "user_other" })), rejected, "for another user");
  assert.deepEqual(await refused(relay.sign(PULL, { iat: now - 180, exp: now - 120 })), rejected, "expired");
  assert.deepEqual(await refused(relay.sign(PULL, { exp: now + 3600 })), rejected, "living longer than the relay gives an event");
  // @ts-expect-error: an event the contract doesn't have
  assert.deepEqual(await refused(relay.sign({ ...PULL, _tag: "push" })), rejected, "not an event the contract knows");
  assert.deepEqual(await refused(relay.sign({ ...PULL, repository: "../../etc" })), rejected, "not a repository name");

  const event = await relay.sign(PULL);
  assert.equal((await relay.deliver(server.tunnelBaseUrl, event)).status, 202);
  assert.deepEqual(await refused(Promise.resolve(event)), [409, { error: "proof_replayed" }], "replayed");
  assert.deepEqual(await heard(), [PULL], "only the one good event was published");
});

test("a runner event for a subscribed installation is published, and one for another installation or repository isn't", async () => {
  const heard = await listen();
  const job: GitHubEvent = { _tag: "workflowJob", installationId: 1, account: "owner", repository: "owner/name", private: true, action: "queued", job: { id: 1, runId: 2, labels: ["self-hosted"], runnerName: null, createdAt: new Date().toISOString(), startedAt: null, completedAt: null } };
  for (const event of [{ ...PULL, repository: "owner/other" }, { ...job, installationId: 2 }, job]) assert.equal((await relay.deliver(server.tunnelBaseUrl, await relay.sign(event))).status, 202);
  assert.deepEqual(await heard(), [job]);
});

test("a request from a browser page, or too large, is refused unread", async () => {
  const event = await relay.sign(PULL);
  assert.deepEqual(await answer(await relay.deliver(server.tunnelBaseUrl, event, { origin: "https://example.com" })), [403, { error: "origin_refused" }]);
  const large = await fetch(`${server.tunnelBaseUrl}/api/github/events`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event: "x".repeat(100_000) }) });
  assert.deepEqual(await answer(large), [413, { error: "payload_too_large" }]);
  // Neither spent the event's ID.
  assert.equal((await relay.deliver(server.tunnelBaseUrl, event)).status, 202);
});

test("events are served on the tunnel listener only, and an unlinked machine answers as for the relay's other requests", async () => {
  const event = await relay.sign(PULL);
  assert.equal((await relay.deliver(server.baseUrl, event)).status, 404);
  const link = join(server.stateDir, ".server", "connect.json");
  await rename(link, `${link}.away`);
  try {
    assert.deepEqual(await answer(await relay.deliver(server.tunnelBaseUrl, event)), [404, { error: "not_linked" }]);
  } finally {
    await rename(`${link}.away`, link);
  }
});
