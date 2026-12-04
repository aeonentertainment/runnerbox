import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import * as QueueConfig from "../runners/QueueConfig.ts";
import { layerCore } from "../server.ts";
import { makeFakeProvider } from "../testing/FakeProvider.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startStandInRelay } from "../testing/standInRelay.ts";
import * as GitHubEventSubscriptions from "./githubEventSubscriptions.ts";
import { GitHubSignIn } from "./GitHubSignIn.ts";

// The subscriptions on a fake clock, over the real link, sign-in and review settings, against a
// stand-in relay on a real socket. The relay's clock moves with the fake one, so proofs stay current.

const writeReviewed = (stateDir: string, repos: ReadonlyArray<string>) => writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
// Waits for `check` to hold, as the stand-in answers on a real socket.
const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 50 && !check(); tries++) await settle();
  assert.ok(check());
};

async function start(prepare: (relay: Awaited<ReturnType<typeof startStandInRelay>>) => void = () => {}) {
  const relay = await startStandInRelay();
  prepare(relay);
  const stateDir = await mkdtemp(join(tmpdir(), "runnerbox-subscriptions-test-"));
  await relay.linkTo(stateDir);
  await writeGitHubSession(stateDir);
  await writeReviewed(stateDir, ["owner/other", "owner/name"]);
  const startedAt = Date.now();
  let offset = 0;
  relay.script.now = () => Date.now() + offset;
  // The fake clock starts at the real time, so the relay can check a proof's times against its own.
  const clock = Layer.effectContext(Layer.build(TestClock.layer()).pipe(Effect.tap((context) => TestClock.setTime(startedAt).pipe(Effect.provide(context)))));
  const queue = QueueConfig.layerTest({ apiBase: "http://127.0.0.1:9", loginBase: "http://127.0.0.1:9", reportEnvPath: "/nonexistent/report.env", app: TEST_APP, timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } });
  const core = layerCore({ stateDir, host: "127.0.0.1", port: 1, provider: makeFakeProvider({ turns: [], available: false }).layer, queue });
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(clock, GitHubEventSubscriptions.layer.pipe(Layer.provide(clock), Layer.provideMerge(core))), scope));
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const posts = () => relay.asked.filter((asked) => asked === "POST /v1/github/subscriptions").length;
  return {
    relay,
    stateDir,
    posts,
    signOut: () => run(Context.get(context, GitHubSignIn).signOut),
    // Moves both clocks on, then lets a pass that woke finish talking to the relay.
    later: async (minutes: number) => {
      offset += minutes * 60_000;
      await run(TestClock.adjust(`${minutes * 60_000} millis`));
      await settle();
    },
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await relay.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

test("the reviewed repositories are subscribed with the user's token, renewed with half a day left, and again when they change", async () => {
  const subject = await start();
  const { relay } = subject;
  try {
    await until(() => relay.subscribed.length === 1);
    assert.deepEqual(relay.subscribed[0], { githubToken: USER_TOKEN, repositories: ["owner/name", "owner/other"] });
    assert.deepEqual(relay.asked.slice(0, 2), ["GET /v1/config", "POST /v1/github/subscriptions"], "the App is checked before the token goes");

    await subject.later(11 * 60);
    assert.equal(subject.posts(), 1, "not renewed while more than half a day is left");
    await subject.later(2 * 60);
    await until(() => relay.subscribed.length === 2);
    assert.deepEqual(relay.subscribed[1]?.repositories, ["owner/name", "owner/other"]);

    await writeReviewed(subject.stateDir, ["owner/name"]);
    await subject.later(1);
    await until(() => relay.subscribed.length === 3);
    assert.deepEqual(relay.subscribed[2]?.repositories, ["owner/name"]);
  } finally {
    await subject.close();
  }
});

test("a relay that offers another App, or no events, never gets the token, and a redirect isn't followed", async () => {
  const subject = await start((relay) => void (relay.script.app = { slug: "another-app", events: true, pass: true }));
  const { relay } = subject;
  try {
    await until(() => relay.asked.length === 1);
    await subject.later(60);
    assert.deepEqual(relay.asked, ["GET /v1/config"], "a relay that didn't offer the App isn't asked again for hours");

    relay.script.app = { slug: TEST_APP.slug, events: false, pass: true };
    await subject.later(6 * 60 + 1);
    await until(() => relay.asked.length === 2);
    assert.deepEqual(relay.asked, ["GET /v1/config", "GET /v1/config"]);

    relay.script.app = { slug: TEST_APP.slug, events: true, pass: false };
    relay.script.redirectTo = `${relay.url}/elsewhere`;
    await subject.later(6 * 60 + 1);
    await until(() => subject.posts() === 1);
    await settle();
    assert.ok(!relay.asked.some((asked) => asked.includes("/elsewhere")));
    assert.equal(relay.bodies.filter((body) => body.includes(USER_TOKEN)).length, 1, "the token went in the one request to the relay that offered the App");
  } finally {
    await subject.close();
  }
});

test("a refusal is asked again after a wait that doubles", async () => {
  const subject = await start((relay) => void (relay.script.refuse = { status: 429, error: "rate_limited" }));
  try {
    await until(() => subject.posts() === 1);
    await subject.later(0.5);
    assert.equal(subject.posts(), 1);
    await subject.later(1);
    await until(() => subject.posts() === 2);
    await subject.later(1);
    assert.equal(subject.posts(), 2, "the second wait is two minutes");
    await subject.later(1.5);
    await until(() => subject.posts() === 3);
  } finally {
    await subject.close();
  }
});

test("signing out of GitHub, or unlinking, stops renewing", async () => {
  const signedOut = await start();
  try {
    await until(() => signedOut.relay.subscribed.length === 1);
    await signedOut.signOut();
    await signedOut.later(13 * 60);
    assert.equal(signedOut.relay.asked.length, 2);
  } finally {
    await signedOut.close();
  }

  const unlinked = await start();
  try {
    await until(() => unlinked.relay.subscribed.length === 1);
    await rm(join(unlinked.stateDir, ".server", "connect.json"));
    await unlinked.later(13 * 60);
    assert.equal(unlinked.relay.asked.length, 2);
  } finally {
    await unlinked.close();
  }
});

test("the token goes to the relay over HTTPS, or plain HTTP on this machine only", () => {
  const { relayOrigin } = GitHubEventSubscriptions;
  assert.equal(relayOrigin("https://relay.example.com/some/path"), "https://relay.example.com");
  assert.equal(relayOrigin("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(relayOrigin("http://relay.example.com"), null);
  assert.equal(relayOrigin("https://user:secret@relay.example.com"), null);
  assert.equal(relayOrigin("not a url"), null);
});
