import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import type { DemandWant } from "runnerbox/src/registrar/protocol.ts";
import { serveDemand } from "runnerbox/src/registrar/serve-demand.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as QueueConfig from "../runners/QueueConfig.ts";
import { layerCore } from "../server.ts";
import { makeFakeProvider } from "../testing/FakeProvider.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startStandInRelay } from "../testing/standInRelay.ts";
import * as GitHubEventSubscriptions from "./GitHubEventSubscriptions.ts";
import { relayOrigin } from "./RelayGitHub.ts";
import { GitHubSignIn } from "./GitHubSignIn.ts";

// The subscriptions on a fake clock, over the real link, sign-in and review settings, against a
// stand-in relay on a real socket. The relay's clock moves with the fake one, so proofs stay current.

type Relay = Awaited<ReturnType<typeof startStandInRelay>>;
const writeReviewed = (stateDir: string, repos: ReadonlyArray<string>) => writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
// Waits for `check` to hold, as the stand-in answers on a real socket.
const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 50 && !check(); tries++) await settle();
  assert.ok(check());
};

// `github` points the server's GitHub at the stand-in, which lists its installations.
async function start(options: { readonly prepare?: (relay: Relay) => void; readonly consent?: boolean; readonly reviewed?: ReadonlyArray<string>; readonly github?: boolean } = {}) {
  const relay = await startStandInRelay();
  options.prepare?.(relay);
  const stateDir = await mkdtemp(join(tmpdir(), "rbx-subs-"));
  await relay.linkTo(stateDir, { relayChecksGitHubAccess: options.consent ?? true });
  await writeGitHubSession(stateDir);
  await writeReviewed(stateDir, options.reviewed ?? ["owner/other", "owner/name"]);
  const startedAt = Date.now();
  let offset = 0;
  relay.script.now = () => Date.now() + offset;
  // How many minute-long sleeps are under way: the loop's wait between passes, never a pass's own timeout.
  let parked = 0;
  const countParked = (fake: Clock.Clock): Clock.Clock => ({
    ...fake,
    sleep: (duration) => (Duration.toMillis(duration) === 60_000 ? Effect.sync(() => void (parked += 1)).pipe(Effect.andThen(fake.sleep(duration)), Effect.ensuring(Effect.sync(() => void (parked -= 1)))) : fake.sleep(duration)),
  });
  // The fake clock starts at the real time, so the relay can check a proof's times against its own.
  const clock = Layer.effectContext(
    Layer.build(TestClock.layer()).pipe(
      Effect.tap((context) => TestClock.setTime(startedAt).pipe(Effect.provide(context))),
      Effect.map((context) => Context.add(context, Clock.Clock, countParked(Context.get(context, Clock.Clock)))),
    ),
  );
  // Until the loop waits for its next pass, so the last one has finished and moving the clock wakes it.
  const betweenPasses = () => until(() => parked > 0);
  const queue = QueueConfig.layerTest({ apiBase: options.github === true ? relay.url : "http://127.0.0.1:9", loginBase: "http://127.0.0.1:9", reportEnvPath: "/nonexistent/report.env", app: TEST_APP, timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } });
  const core = layerCore({ stateDir, host: "127.0.0.1", port: 1, provider: makeFakeProvider({ turns: [], available: false }).layer, queue });
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(clock, GitHubEventSubscriptions.layer.pipe(Layer.provide(clock), Layer.provideMerge(core))), scope));
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const subscriptions = Context.get(context, GitHubEventSubscriptions.GitHubEventSubscriptions);
  return {
    relay,
    stateDir,
    posts: () => relay.asked.filter((asked) => asked === "POST /v1/github/subscriptions").length,
    signOut: () => run(Context.get(context, GitHubSignIn).signOut),
    consent: (allowed: boolean) => run(Context.get(context, CloudLink.CloudLink).setRelayChecksGitHubAccess(allowed)),
    covers: (repository: string) => run(subscriptions.coversRepository(repository)),
    coversInstallation: (installationId: number) => run(subscriptions.coversInstallation(installationId)),
    // Asks how many jobs wait for these kinds, as a runner pool in `up` does over the registrar socket.
    pool: (wants: ReadonlyArray<DemandWant>) => serveDemand(stateDir, wants.map((want, index) => ({ name: `kind-${index}`, want })))(),
    betweenPasses,
    // Moves both clocks on once the loop is waiting, then waits for any pass that woke to finish.
    later: async (minutes: number) => {
      await betweenPasses();
      offset += minutes * 60_000;
      await run(TestClock.adjust(`${minutes * 60_000} millis`));
      await betweenPasses();
    },
    // Shuts the services down, as stopping `serve` does, and leaves the relay up.
    stop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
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
    await subject.betweenPasses();
    assert.equal(await subject.covers("Owner/Name"), true);

    await subject.later(11 * 60);
    assert.equal(subject.posts(), 1, "not renewed while more than half a day is left");
    await subject.later(2 * 60);
    await until(() => relay.subscribed.length === 2);
    assert.deepEqual(relay.subscribed[1]?.repositories, ["owner/name", "owner/other"]);

    await writeReviewed(subject.stateDir, ["owner/name"]);
    await subject.later(1);
    await until(() => relay.subscribed.length === 3);
    assert.deepEqual(relay.subscribed[2]?.repositories, ["owner/name"]);
    assert.equal(await subject.covers("owner/other"), false, "a repository no longer reviewed stops counting");
  } finally {
    await subject.close();
  }
});

test("nothing is asked of the relay until the owner lets it check GitHub access, and it stops when they take that back", async () => {
  const subject = await start({ consent: false, github: true });
  const { relay } = subject;
  try {
    await subject.pool([{ label: "example-linux", org: "owner" }]);
    await settle();
    await subject.later(13 * 60);
    assert.deepEqual(relay.asked, [], "not even its config, nor GitHub for the pool's installation");

    await subject.consent(true);
    await subject.later(1);
    await until(() => relay.subscribed.length === 1);

    await subject.consent(false);
    await subject.later(13 * 60);
    assert.equal(subject.posts(), 1);
    assert.equal(await subject.covers("owner/name"), false);
  } finally {
    await subject.close();
  }
});

test("a relay that offers another App, or no events, never gets the token, and a redirect isn't followed", async () => {
  const subject = await start({ prepare: (relay) => void (relay.script.app = { slug: "another-app", events: true, pass: true }) });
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
    await subject.betweenPasses();
    assert.ok(!relay.asked.some((asked) => asked.includes("/elsewhere")));
    assert.equal(relay.bodies.filter((body) => body.includes(USER_TOKEN)).length, 1, "the token went in the one request to the relay that offered the App");
  } finally {
    await subject.close();
  }
});

test("a refusal is asked again after a wait that doubles, and the relay calling the token invalid leaves the sign-in alone", async () => {
  const subject = await start({ prepare: (relay) => void (relay.script.refuse = { status: 401, error: "github_token_invalid" }) });
  const session = join(subject.stateDir, ".server", "github-session.json");
  const before = await readFile(session, "utf8");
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
    assert.equal(await readFile(session, "utf8"), before);
    assert.ok(subject.relay.bodies.filter((body) => body.includes(USER_TOKEN)).length === 3, "the same token each time");
  } finally {
    await subject.close();
  }
});

test("a partial refusal subscribes the rest, and past 20 repositories only the first 20 are asked for", async () => {
  const many = Array.from({ length: 25 }, (_, index) => `owner/repo-${String(index).padStart(2, "0")}`);
  const subject = await start({ reviewed: many, prepare: (relay) => void (relay.script.noPush = ["owner/repo-03"]) });
  try {
    await until(() => subject.relay.subscribed.length === 1);
    assert.deepEqual(subject.relay.subscribed[0]?.repositories, many.slice(0, 20));
    await subject.betweenPasses();
    assert.equal(await subject.covers("owner/repo-02"), true);
    assert.equal(await subject.covers("owner/repo-03"), false, "refused");
    assert.equal(await subject.covers("owner/repo-21"), false, "never asked for");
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

test("shutting down mid-call drops the request to the relay at once", async () => {
  const subject = await start({ prepare: (relay) => void (relay.script.hang = true) });
  try {
    await until(() => subject.posts() === 1);
    const started = Date.now();
    await subject.stop();
    assert.ok(Date.now() - started < 2_000);
    await until(() => subject.relay.hung.closed === 1);
  } finally {
    await subject.close();
  }
});

test("the token goes to the relay over HTTPS, or plain HTTP on this machine only", () => {
  assert.equal(relayOrigin("https://relay.example.com/some/path"), "https://relay.example.com");
  assert.equal(relayOrigin("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(relayOrigin("http://[::1]:8787"), "http://[::1]:8787");
  assert.equal(relayOrigin("http://localhost.:8787"), null);
  assert.equal(relayOrigin("http://relay.example.com"), null);
  assert.equal(relayOrigin("https://user:secret@relay.example.com"), null);
  assert.equal(relayOrigin("not a url"), null);
});

test("the accounts a runner pool serves get runner events for their installations, and one refused doesn't stop the rest", async () => {
  const subject = await start({
    github: true,
    reviewed: ["owner/name"],
    prepare: (relay) => {
      // Installation 200 is on GitHub's second page.
      const others = Array.from({ length: 120 }, (_, index) => ({ id: 1000 + index, account: `someone-else-${index}` }));
      relay.script.installations = [{ id: 100, account: "owner" }, ...others, { id: 200, account: "Other-Org" }, { id: 300, account: "someone-else" }];
      relay.script.notAdmin = [200];
    },
  });
  const { relay } = subject;
  try {
    await until(() => relay.subscribed.length === 1);
    assert.deepEqual(relay.runnersAsked, [], "no pool has asked yet");
    // One kind in an org, one in a repository of another account, which is its owner's installation.
    await subject.pool([{ label: "example-linux", org: "owner" }, { label: "example-linux", repo: "other-org/tool" }]);
    await subject.later(1);
    await until(() => relay.runnersAsked.length === 2);
    assert.deepEqual(relay.runnersAsked, [{ githubToken: USER_TOKEN, installationId: 100 }, { githubToken: USER_TOKEN, installationId: 200 }]);
    assert.deepEqual(
      relay.asked.filter((asked) => asked.startsWith("GET /user/installations")),
      ["GET /user/installations?per_page=100&page=1", "GET /user/installations?per_page=100&page=2"],
      "which installation an account is comes from GitHub, page by page until a short one",
    );
    await subject.betweenPasses();
    assert.equal(await subject.coversInstallation(100), true);
    assert.equal(await subject.coversInstallation(200), false, "refused: not its org's admin");
    assert.equal(await subject.coversInstallation(300), false, "no pool serves it");
    assert.equal(await subject.covers("owner/name"), true, "pull request events still renewed alongside");
  } finally {
    await subject.close();
  }
});

test("a pass that fails partway keeps the installations it subscribed before it failed", async () => {
  const subject = await start({
    github: true,
    reviewed: ["owner/name"],
    prepare: (relay) => {
      relay.script.installations = [{ id: 100, account: "owner" }, { id: 200, account: "other-org" }];
      relay.script.limited = [200];
    },
  });
  const { relay } = subject;
  try {
    await until(() => relay.subscribed.length === 1);
    await subject.pool([{ label: "example-linux", org: "owner" }, { label: "example-linux", org: "other-org" }]);
    await subject.later(1);
    await until(() => relay.runnersAsked.length === 2);
    await subject.betweenPasses();
    assert.equal(await subject.coversInstallation(100), true, "taken before the pass failed");
    assert.equal(await subject.coversInstallation(200), false);
  } finally {
    await subject.close();
  }
});
