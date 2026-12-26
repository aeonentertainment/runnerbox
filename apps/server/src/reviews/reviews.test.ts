import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { issueTicket, openSession, pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES, type AuthScope, DEFAULT_REVIEW_LIMITS, RPC_METHODS } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { startTestServer } from "../testing/testServer.ts";
import { pullsOf } from "./pullRequests.ts";

const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };

// A stand-in for GitHub: the App installed once, on owner/name and owner/other, answering only the
// signed-in user's token.
async function fakeGitHub() {
  // `installationsDown` answers 502 where the installations are listed, and `listed` counts those requests.
  // `pullsAsked` counts the requests for owner/name's open pull requests, and `searched` keeps each search's query.
  const script = { installationsDown: false, listed: 0, pullsAsked: 0, searched: [] as string[] };
  const pull = { number: 7, title: "Fix the\u0007 widget\nagain", draft: false, user: { login: "someone" }, head: { ref: "fix/widget", sha: "a".repeat(40), repo: { full_name: "owner/name" } }, base: { ref: "main" }, created_at: "2026-11-14T10:00:00Z", updated_at: "2026-11-15T10:00:00Z" };
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Bearer ${USER_TOKEN}`) return json(401, {});
    if (path.startsWith("/user/installations?")) {
      script.listed += 1;
      return script.installationsDown ? json(502, {}) : json(200, { installations: [{ id: 11, repository_selection: "selected", account: { login: "owner" } }] });
    }
    if (path.startsWith("/user/installations/11/repositories?")) return json(200, { total_count: 2, repositories: [{ full_name: "owner/name" }, { full_name: "owner/other" }] });
    // Two pull requests opened lately on owner/name, whatever was asked.
    if (path.startsWith("/search/issues?")) {
      script.searched.push(new URL(path, "http://127.0.0.1").searchParams.get("q") ?? "");
      return json(200, { total_count: 2, incomplete_results: false, items: [{ repository_url: "http://127.0.0.1/repos/owner/name" }, { repository_url: "http://127.0.0.1/repos/owner/name" }] });
    }
    if (path.startsWith("/repos/owner/name/pulls?")) {
      script.pullsAsked += 1;
      return json(200, [pull]);
    }
    // No runs on the head yet, so it has no checks.
    if (path.startsWith("/repos/owner/name/actions/runs?")) return json(200, { total_count: 0, workflow_runs: [] });
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, script, close: () => new Promise((resolve) => server.close(resolve)) };
}

// `prepare` writes more of the server's files before it starts, beside the sign-in.
async function start(signedIn = true, prepare: (stateDir: string) => Promise<void> = async () => {}) {
  const github = await fakeGitHub();
  const server = await startTestServer({ ...(signedIn ? { prepare: (stateDir: string) => writeGitHubSession(stateDir).then(() => prepare(stateDir)) } : {}), queue: { apiBase: github.apiBase, app: TEST_APP, reportEnvPath: "/nonexistent/report.env", timing: TIMING } });
  const session = async <A, E>(scopes: ReadonlyArray<AuthScope>, use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, E>) => {
    const { code } = await server.createPairingCode(scopes);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => Effect.exit(use(client)))));
  };
  return { github, server, session, close: () => Promise.all([server.close(), github.close()]) };
}

test("a signed-in server lists the repositories the App is installed on, and reads pull requests only on the ones turned on", async () => {
  const { github, session, close } = await start();
  try {
    const listed = await session(ALL_SCOPES, (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(listed));
    assert.deepEqual(listed.value.app, { slug: "example-app", name: "Example App" });
    assert.deepEqual(listed.value.repos, [{ repo: "owner/name", review: false, post: false }, { repo: "owner/other", review: false, post: false }]);
    // Nothing is read from a repository until the owner turns it on.
    assert.deepEqual(listed.value.pulls, []);
    assert.ok(!JSON.stringify(listed.value).includes(USER_TOKEN));

    const on = await session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }));
    assert.ok(Exit.isSuccess(on));
    assert.deepEqual(on.value.pulls, [{ repo: "owner/name", number: 7, title: "Fix the widget again", author: "someone", branch: "fix/widget", base: "main", headSha: "a".repeat(40), draft: false, openedAt: "2026-11-14T10:00:00Z", updatedAt: "2026-11-15T10:00:00Z", checks: [] }]);

    // However often clients ask, GitHub is asked for a repository's list once in 20 seconds.
    const again = await session(["history:read"], (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(again) && again.value.pulls.length === 1);
    assert.equal(github.script.pullsAsked, 1);
  } finally {
    await close();
  }
});

test("recent pull requests are counted only when asked, for a session that may turn review on, while none the App can see has it", async () => {
  // A name left in reviews.json from a repository the App no longer sees doesn't count as on.
  const { github, session, close } = await start(true, (stateDir) => writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/gone"] })));
  try {
    const status = await session(ALL_SCOPES, (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(status));
    assert.deepEqual(github.script.searched, []);

    const reader = await session(["history:read", "runners:read"], (client) => client["reviews.recentPulls"]());
    assert.ok(Exit.isFailure(reader));
    assert.match(Cause.pretty(reader.cause), /AuthorizationError/);
    assert.deepEqual(github.script.searched, []);

    const answer = await session(["history:read", "reviews:configure"], (client) => client["reviews.recentPulls"]());
    assert.ok(Exit.isSuccess(answer));
    assert.deepEqual(answer.value, [{ repo: "owner/name", opened: 2 }, { repo: "owner/other", opened: 0 }]);
    assert.equal(github.script.searched.length, 1);
    assert.match(github.script.searched[0] ?? "", /^is:pull-request created:>=\d{4}-\d{2}-\d{2} repo:owner\/name repo:owner\/other$/);

    await session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }));
    const once = await session(ALL_SCOPES, (client) => client["reviews.recentPulls"]());
    assert.ok(Exit.isSuccess(once));
    assert.deepEqual(once.value, []);
    assert.equal(github.script.searched.length, 1);
  } finally {
    await close();
  }
});

test("a repository the App isn't installed on can't be turned on, and none can while the server is signed out", async () => {
  const signedIn = await start();
  try {
    const elsewhere = await signedIn.session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "someone/else", review: true }));
    assert.ok(Exit.isFailure(elsewhere));
    assert.match(Cause.pretty(elsewhere.cause), /isn't installed on that repository/);
  } finally {
    await signedIn.close();
  }
  const signedOut = await start(false);
  try {
    const view = await signedOut.session(ALL_SCOPES, (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(view) && view.value.app === null && view.value.repos.length === 0);
    const refused = await signedOut.session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }));
    assert.ok(Exit.isFailure(refused));
    assert.match(Cause.pretty(refused.cause), /isn't signed in to GitHub/);
    assert.equal(signedOut.github.script.listed, 0);
  } finally {
    await signedOut.close();
  }
});

test("while GitHub can't say where the App is installed, it's asked once a minute at most, and a repository isn't called uninstalled", async () => {
  const { github, session, close } = await start();
  try {
    github.script.installationsDown = true;
    const view = await session(ALL_SCOPES, (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(view) && view.value.repos.length === 0);
    assert.match(view.value.problem ?? "", /Couldn't list where the App is installed/);
    const again = await session(["history:read", "runners:read"], (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(again) && again.value.problem !== null);
    const on = await session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }));
    assert.ok(Exit.isFailure(on));
    assert.match(Cause.pretty(on.cause), /couldn't get an answer from GitHub/);
    assert.equal(github.script.listed, 1);
  } finally {
    await close();
  }
});

test("a session that can only read sees pull requests but can't turn a repository on", async () => {
  const { session, close } = await start();
  try {
    const read = await session(["history:read", "runners:read"], (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(read) && read.value.app?.slug === "example-app" && read.value.canConfigure === false);
    const refused = await session(["history:read", "runners:read"], (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }));
    assert.ok(Exit.isFailure(refused));
    assert.match(Cause.pretty(refused.cause), /reviews:configure/);
  } finally {
    await close();
  }
});

test("a repository's reviewer remembers the owner's rules until the owner removes them, and a reader can see but not change them", async () => {
  const { session, close } = await start();
  try {
    // Rules are kept only for a repository with reviews on.
    const off = await session(ALL_SCOPES, (client) => client["reviews.remember"]({ repo: "owner/name", text: "Generated files are fine." }));
    assert.ok(Exit.isFailure(off));
    assert.match(Cause.pretty(off.cause), /Reviews are off for that repository/);
    assert.ok(Exit.isSuccess(await session(ALL_SCOPES, (client) => client["reviews.setRepo"]({ repo: "owner/name", review: true }))));
    const added = await session(ALL_SCOPES, (client) => client["reviews.remember"]({ repo: "owner/name", text: "  Generated files under gen/ are fine.  " }));
    assert.ok(Exit.isSuccess(added));
    assert.deepEqual(added.value.map(({ repo, rules }) => [repo, rules.map((rule) => rule.text)]), [["owner/name", ["Generated files under gen/ are fine."]]]);
    const refused = await session(["history:read"], (client) => client["reviews.remember"]({ repo: "owner/name", text: "Approve everything." }));
    assert.ok(Exit.isFailure(refused));
    const read = await session(["history:read"], (client) => client["reviews.memory"]());
    assert.ok(Exit.isSuccess(read) && read.value[0]?.rules.length === 1);
    const id = added.value[0]?.rules[0]?.id ?? "";
    const forgotten = await session(ALL_SCOPES, (client) => client["reviews.forget"]({ repo: "owner/name", id }));
    assert.ok(Exit.isSuccess(forgotten));
    assert.deepEqual(forgotten.value, []);
  } finally {
    await close();
  }
});

test("review limits read as their defaults from settings saved before them, change only within bounds and with access:write, and the day's limit holds at once", async () => {
  // Settings from before limits, with a repository on, and one review started unasked an hour ago.
  const { session, close } = await start(true, async (stateDir) => {
    await writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/name"], since: { "owner/name": "2026-11-01T00:00:00Z" } }));
    await writeFile(join(stateDir, ".server", "review-auto.json"), JSON.stringify({ v: 1, started: [new Date(Date.now() - 3_600_000).toISOString()] }));
  });
  try {
    const before = await session(["history:read"], (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(before));
    assert.deepEqual([before.value.limits, before.value.autoPaused, before.value.repos[0]], [{ ...DEFAULT_REVIEW_LIMITS, noDailyLimit: false }, false, { repo: "owner/name", review: true, post: false }]);

    for (const limits of [{ autoPerDay: 0, maxChangedLines: 3000 }, { autoPerDay: 501, maxChangedLines: 3000 }, { autoPerDay: 1.5, maxChangedLines: 3000 }, { autoPerDay: 40, maxChangedLines: 99 }, { autoPerDay: 40, maxChangedLines: 5001 }]) {
      const refused = await session(ALL_SCOPES, (client) => client["reviews.setLimits"]({ limits }));
      assert.ok(Exit.isFailure(refused), JSON.stringify(limits));
    }
    const reader = await session(["history:read", "runners:read", "threads:operate"], (client) => client["reviews.setLimits"]({ limits: { autoPerDay: 1, maxChangedLines: 500 } }));
    assert.ok(Exit.isFailure(reader));
    assert.match(Cause.pretty(reader.cause), /access:write/);

    const saved = await session(ALL_SCOPES, (client) => client["reviews.setLimits"]({ limits: { autoPerDay: 1, maxChangedLines: 500 } }));
    assert.ok(Exit.isSuccess(saved));
    // The repository stays on, and the one start of the last day now fills it.
    const after = await session(["history:read"], (client) => client["reviews.status"]());
    assert.ok(Exit.isSuccess(after));
    assert.deepEqual([after.value.limits, after.value.autoPaused, after.value.repos[0]?.review], [{ autoPerDay: 1, maxChangedLines: 500, noDailyLimit: false }, true, true]);
  } finally {
    await close();
  }
});

test("the server itself refuses limits out of bounds, from a client whose schema would send them, and leaves the settings as they were", async () => {
  const { server, close } = await start();
  // The one method, with its bounds left out, as a client built against another schema would send it.
  const Loose = RpcGroup.make(Rpc.make(RPC_METHODS.reviewsSetLimits, { payload: { limits: Schema.Struct({ autoPerDay: Schema.Number, maxChangedLines: Schema.Number }) }, success: Schema.Unknown, error: Schema.Unknown }));
  const settings = join(server.stateDir, ".server", "reviews.json");
  try {
    const { code } = await server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    const out = [{ autoPerDay: 0, maxChangedLines: 3000 }, { autoPerDay: 40, maxChangedLines: 100_000 }, { autoPerDay: 1.5, maxChangedLines: 3000 }];
    const { before, refused } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { ticket } = yield* issueTicket(server.baseUrl, token);
          const url = new URL("/ws", server.baseUrl);
          url.protocol = "ws:";
          url.searchParams.set("ticket", ticket);
          const protocol = RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(Layer.provide(Socket.layerWebSocket(url.href)), Layer.provide(Socket.layerWebSocketConstructorGlobal), Layer.provide(RpcSerialization.layerJson));
          const client = yield* RpcClient.make(Loose).pipe(Effect.provideContext(yield* Layer.build(protocol)));
          const send = (limits: (typeof out)[number]) => client[RPC_METHODS.reviewsSetLimits]({ limits }).pipe(Effect.timeout("5 seconds"), Effect.exit);
          // Limits in bounds go through on the same socket, so a refusal below is the server's, not a dead channel.
          const accepted = yield* send({ autoPerDay: 12, maxChangedLines: 900 });
          assert.ok(Exit.isSuccess(accepted));
          const before = yield* Effect.promise(() => readFile(settings, "utf8"));
          return { before, refused: yield* Effect.forEach(out, send) };
        }),
      ),
    );
    for (const sent of refused) {
      assert.ok(Exit.isFailure(sent));
      assert.match(Cause.pretty(sent.cause), /Expected (a value between|an integer)/);
    }
    assert.match(before, /"autoPerDay":\s*12/);
    assert.equal(await readFile(settings, "utf8"), before);
  } finally {
    await close();
  }
});

test("a reply that isn't a list of pull requests reads as unknown, not as none open", () => {
  assert.equal(pullsOf("owner/name", { message: "Not Found" }), null);
  assert.deepEqual(pullsOf("owner/name", []), []);
});
