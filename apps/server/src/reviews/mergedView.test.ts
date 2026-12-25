import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { createProof, createProofKey } from "@runnerbox/connect/dpop";
import { ALL_SCOPES, type Inbox, notAProblemRule, type Review, type ReviewFinding, type ReviewsView } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import { TEST_GRANT, writeTestLink } from "../testing/connectGrant.ts";
import { TEST_APP, USER_TOKEN, writeGitHubSession } from "../testing/githubSession.ts";
import { mcpSession } from "../testing/mcpClient.ts";
import { startTestServer } from "../testing/testServer.ts";

const TIMING = { pollMs: 50, slowMs: 300, maxBackoffMs: 400, idleMs: 200, checkMs: 20 };
const HOUR_MS = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString();
const sha = (digit: number) => String(digit).repeat(40);

// GitHub with owner/name (open 7; merged 5 and 6 unreviewed, 4 reviewed after, 3 before, 2 a bot's) and
// owner/other (merged 11), serving no pull request's page. `closedDown` fails owner/name's closed list.
async function fakeGitHub() {
  const script = { closedDown: false };
  const pull = (repo: string, number: number, mergedAt: string | null, login = "someone") => ({ number, title: `Change ${number}`, draft: false, user: { login }, head: { ref: `fix/${number}`, sha: sha(number % 10), repo: { full_name: repo } }, base: { ref: "main" }, created_at: ago(24 * 20), updated_at: mergedAt ?? ago(1), merged_at: mergedAt });
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Bearer ${USER_TOKEN}`) return json(401, {});
    if (path.startsWith("/user/installations?")) return json(200, { installations: [{ id: 11, repository_selection: "selected", account: { login: "owner" } }] });
    if (path.startsWith("/user/installations/11/repositories?")) return json(200, { total_count: 2, repositories: [{ full_name: "owner/name" }, { full_name: "owner/other" }] });
    if (path.startsWith("/repos/owner/name/pulls?state=closed&")) {
      if (script.closedDown) return json(502, {});
      return json(200, [pull("owner/name", 4, ago(1)), pull("owner/name", 5, ago(2)), pull("owner/name", 3, ago(3)), pull("owner/name", 2, ago(4), "helper[bot]"), pull("owner/name", 1, null), pull("owner/name", 6, ago(24 * 7.5))]);
    }
    if (path.startsWith("/repos/owner/other/pulls?state=closed&")) return json(200, [pull("owner/other", 11, ago(5))]);
    if (path.startsWith("/repos/owner/name/pulls?")) return json(200, [{ ...pull("owner/name", 7, null), updated_at: ago(30) }]);
    if (path.startsWith("/repos/owner/other/pulls?")) return json(200, []);
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, script, close: () => new Promise((resolve) => server.close(resolve)) };
}

const P1: ReviewFinding = { priority: "P1", title: "A gone runner keeps its job", path: "src/queue.ts", startLine: 4, endLine: 6, body: "It stays assigned.", rule: null, code: [] };
const review = (number: number, merged: boolean): Review => ({
  id: `kept-${number}`, repo: "owner/name", number, title: `Change ${number}`, author: "someone", branch: `fix/${number}`, base: "main", headSha: sha(number), additions: 3, deletions: 1, changedFiles: 1,
  state: "done", startedAt: ago(0.5), finishedAt: ago(0.4), model: "opus", costUsd: null, filesRead: 2, score: 3, impact: "medium", reach: null, verdict: null,
  findings: [P1], problem: null,
  ...(merged ? { merged: true as const } : {}),
});

async function start() {
  const github = await fakeGitHub();
  const server = await startTestServer({
    prepare: async (stateDir) => {
      await writeGitHubSession(stateDir);
      const month = ago(24 * 30);
      await writeFile(join(stateDir, ".server", "reviews.json"), JSON.stringify({ v: 1, repos: ["owner/name", "owner/other"], since: { "owner/name": month, "owner/other": month } }));
      const dir = join(stateDir, ".server", "reviews", "owner", "name");
      await mkdir(dir, { recursive: true });
      for (const [number, merged] of [[4, true], [3, false]] as const) await writeFile(join(dir, `${number}.json`), JSON.stringify({ v: 1, reviews: [review(number, merged)] }));
    },
    queue: { apiBase: github.apiBase, app: TEST_APP, reportEnvPath: "/nonexistent/report.env", timing: TIMING },
  });
  const app = async <A>(use: (client: Effect.Success<ReturnType<typeof openSession>>["client"]) => Effect.Effect<A, unknown>) => {
    const { code } = await server.createPairingCode(ALL_SCOPES);
    const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));
  };
  // A Connect session, through the tunnel, as the relay's credential would make one.
  const connected = async () => {
    const key = await createProofKey();
    const prove = (request: { method: string; url: string }) => createProof(key, request);
    await writeTestLink(server.stateDir);
    const bound = await Effect.runPromise(server.auth.createPairingCode(ALL_SCOPES, { proofKeyThumbprint: key.thumbprint, connect: TEST_GRANT }));
    const { token } = await Effect.runPromise(pairWithCode(server.tunnelBaseUrl, bound.code, "connect", prove));
    return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.tunnelBaseUrl, token, prove), ({ client }) => client["reviews.status"]())));
  };
  return { github, server, app, connected, close: () => Promise.all([server.close(), github.close()]) };
}

const shown = (view: ReviewsView) => (view.merged ?? []).map((row) => [row.repo, row.number, row.ended === true ? "ended" : row.review === undefined ? "owed" : `reviewed, ${row.review.p1} P1`]);

test("the view lists what merged owing a review, what went a week without one, and what was reviewed after merging, on the repositories it reads open ones of, to a Connect session as to the owner", async () => {
  const { server, app, connected, close } = await start();
  try {
    await server.checkReviews();
    const expected = [
      ["owner/name", 4, "reviewed, 1 P1"],
      ["owner/name", 5, "owed"],
      ["owner/other", 11, "owed"],
      ["owner/name", 6, "ended"],
    ];
    const owner = await app((client) => client["reviews.status"]());
    assert.deepEqual(shown(owner), expected);
    assert.deepEqual(owner.pulls.map((pull) => pull.number), [7]);
    // What a row is shown and opened with, and nothing that decides a skip.
    const { openedAt: _opened, mergedAt: _merged, ...row } = owner.merged?.find((each) => each.number === 5) ?? {};
    assert.deepEqual(row, { repo: "owner/name", number: 5, title: "Change 5", author: "someone", branch: "fix/5", base: "main", headSha: sha(5) });
    const connect = await connected();
    assert.deepEqual(shown(connect), expected);

    // Turned off, a repository's merges leave the view at once, before the pass reads again.
    await app((client) => client["reviews.setRepo"]({ repo: "owner/other", review: false }));
    assert.deepEqual(shown(await connected()), expected.filter(([repo]) => repo === "owner/name"));
    assert.deepEqual(shown(await app((client) => client["reviews.status"]())), expected.filter(([repo]) => repo === "owner/name"));
  } finally {
    await close();
  }
});

test("when GitHub doesn't answer for what merged, the view keeps the rows from the read before and says so, and kept reviews it can't read leave the list out rather than empty", async () => {
  const { github, server, app, close } = await start();
  try {
    await server.checkReviews();
    const before = shown(await app((client) => client["reviews.status"]()));
    assert.equal(before.length, 4);
    // The pass reads what merged again 5 minutes on, and GitHub answers 502.
    github.script.closedDown = true;
    await server.checkReviewsLater(6 * 60_000);
    const failed = await app((client) => client["reviews.status"]());
    assert.deepEqual(shown(failed), before);
    assert.equal(failed.problem, "Couldn't read what merged on owner/name just now, so those shown are from the read before.");
    // The inbox keeps its items too, rather than dropping them until GitHub answers again.
    const inbox = await app((client) => client["inbox.list"]({ days: 7, reviews: true }));
    assert.deepEqual(reviewKinds(inbox).map(([id]) => id).toSorted(), ["late_finding:owner/name#4", "unreviewed_merges:owner/name", "unreviewed_merges:owner/other"]);

    // A folder of kept reviews it can't open: nothing can be said owed, so there's no list at all.
    // Root opens any folder, so there's nothing to show there.
    if (process.getuid?.() === 0) return;
    const unreadable = join(server.stateDir, ".server", "reviews", "owner", "other");
    await mkdir(unreadable, { recursive: true });
    await chmod(unreadable, 0);
    try {
      await server.checkReviewsLater(7 * 60_000);
      const view = await app((client) => client["reviews.status"]());
      assert.equal(view.merged, undefined);
      assert.deepEqual(view.pulls.map((pull) => pull.number), [7]);
    } finally {
      await chmod(unreadable, 0o700);
    }
  } finally {
    await close();
  }
});

const reviewKinds = (inbox: Inbox) => inbox.items.filter((item) => item.kind === "unreviewed_merges" || item.kind === "late_finding").map((item) => [item.id, (item.pulls ?? []).map((pull) => pull.number)]);

test("the inbox names each repository's merges owed a review past 2 hours and each P1 a review after merging found, to a client that asks and to agents, and to no older client", async () => {
  const { server, app, close } = await start();
  try {
    await server.checkReviews();
    const expected = [
      ["unreviewed_merges:owner/name", [6, 5]],
      ["unreviewed_merges:owner/other", [11]],
      ["late_finding:owner/name#4", [4]],
    ];
    const asked = await app((client) => client["inbox.list"]({ days: 7, reviews: true }));
    assert.deepEqual(reviewKinds(asked).toSorted(), expected.toSorted());
    // They need the owner, so the headline counts them.
    assert.ok(asked.summary.needYou >= 3);
    // A client from before these kinds doesn't ask, and gets none it couldn't read.
    assert.deepEqual(reviewKinds(await app((client) => client["inbox.list"]({ days: 7 }))), []);
    const { request } = await mcpSession(`${server.baseUrl}/mcp`, await server.mintMcpToken());
    const { body } = await request("tools/call", { name: "ci_inbox", arguments: { days: 7 } });
    const agent: Inbox = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
    assert.deepEqual(reviewKinds(agent).toSorted(), expected.toSorted());

    // Saying the P1 isn't a problem ends its item.
    await app((client) => client["reviews.remember"]({ repo: "owner/name", text: notAProblemRule(P1), from: { number: 4 } }));
    assert.deepEqual(reviewKinds(await app((client) => client["inbox.list"]({ days: 7, reviews: true }))).toSorted(), expected.slice(0, 2).toSorted());
    // A repository turned off leaves the inbox at once, as it leaves the view, its reviews after merging included.
    const [kept] = (await app((client) => client["reviews.memory"]())).flatMap((repo) => repo.rules);
    await app((client) => client["reviews.forget"]({ repo: "owner/name", id: kept?.id ?? "" }));
    assert.equal(reviewKinds(await app((client) => client["inbox.list"]({ days: 7, reviews: true }))).length, 3);
    await app((client) => client["reviews.setRepo"]({ repo: "owner/name", review: false }));
    assert.deepEqual(reviewKinds(await app((client) => client["inbox.list"]({ days: 7, reviews: true }))), [["unreviewed_merges:owner/other", [11]]]);
    // Settling one hides it until another merge there goes overdue.
    const own = await app((client) => client["inbox.settle"]({ id: "unreviewed_merges:owner/other" }));
    const status = async () => (await app((client) => client["inbox.list"]({ days: 7, reviews: true }))).items.find((item) => item.id === "unreviewed_merges:owner/other")?.state?.status;
    assert.equal(await status(), "settled");
    // Undo names its own settle: one that names another changes nothing, its own undoes it.
    await app((client) => client["inbox.unsettle"]({ id: "unreviewed_merges:owner/other", settledAt: "2000-01-01T00:00:00.000Z" }));
    assert.equal(await status(), "settled");
    await app((client) => client["inbox.unsettle"]({ id: "unreviewed_merges:owner/other", settledAt: own!.settledAt }));
    assert.notEqual(await status(), "settled");
  } finally {
    await close();
  }
});
